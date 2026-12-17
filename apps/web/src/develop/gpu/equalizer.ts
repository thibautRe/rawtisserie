/**
 * The contrast equalizer on the GPU (roadmap 2.8, its spatial stages): an equalizer
 * step's values (`DetailJob` of kind `equalizer`: log₂ luminance and colour, 4 a pixel,
 * as `equalizer::prepare` makes them) run through its bands with WebGPU compute.
 * Rust compiles the bands (`equalizer::gpu`, `GpuEqualizer`); the shaders mirror only
 * `tap5`, `filter_rows`, `filter_columns` and `equalize`'s update, in the same order
 * (`crates/pipeline/tests/gpu_detail_jobs.rs` has them in Rust, checked against the
 * developer). Within a level of the CPU on a GPU that fuses multiply-adds: used as it is.
 *
 * Per band, a row pass (the band's input → `tmp`) then a column pass (`tmp` → the next
 * band's input), which adds the band's change to the output.
 */

import { Buffers, USAGE, bind, compile, readBack } from './compute';

/** `GpuEqualizer` in Rust. */
export interface GpuEqualizerStep {
  bands: { mult: number; luma: number[]; chroma: number[] }[];
  filter: number[];
  /** `fast_exp_neg`'s 1.0 bits and slope, as floats. */
  exp: [number, number];
}

const WORKGROUP = 16;

const SHADER = /* wgsl */ `
struct Band {
  width: u32,
  height: u32,
  mult: u32,
  // [boost, threshold, sharpen, applied]
  luma: vec4f,
  chroma: vec4f,
  f0: f32,
  f1: f32,
  f2: f32,
  f3: f32,
  f4: f32,
  exp_one: f32,
  exp_slope: f32,
}

@group(0) @binding(0) var<uniform> band: Band;
// rows: the band's input; columns: the row pass.
@group(0) @binding(1) var<storage, read> src: array<vec4f>;
// rows: the row pass; columns: the band's input, replaced by the next band's.
@group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
// columns: the output.
@group(0) @binding(3) var<storage, read_write> values: array<vec4f>;

fn fast_exp_neg(x: f32) -> f32 {
  return bitcast<f32>(u32(max(band.exp_one - x * band.exp_slope, 0.0)));
}

// \`tap5\` for luminance (x) and colour (yzw), each with its band's sharpening.
fn eaw(centre: vec4f, t: array<vec4f, 5>) -> vec4f {
  let f = array<f32, 5>(band.f0, band.f1, band.f2, band.f3, band.f4);
  var sum_l = 0.0;
  var weight_l = 0.0;
  var sum_c = vec3f(0.0);
  var weight_c = 0.0;
  for (var k = 0; k < 5; k++) {
    let v = t[k];
    let dl = v.x - centre.x;
    let wl = f[k] * fast_exp_neg(band.luma.z * (dl * dl));
    sum_l += wl * v.x;
    weight_l += wl;
    let dc = v.yzw - centre.yzw;
    var d2 = dc.x * dc.x;
    d2 += dc.y * dc.y;
    d2 += dc.z * dc.z;
    let wc = f[k] * fast_exp_neg(band.chroma.z * d2);
    sum_c += wc * v.yzw;
    weight_c += wc;
  }
  let inv_l = 1.0 / weight_l;
  let inv_c = 1.0 / weight_c;
  return vec4f(sum_l * inv_l, sum_c * inv_c);
}

fn soft_threshold(x: f32, t: f32) -> f32 {
  return max(x - t, 0.0) + min(x + t, 0.0);
}

@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn rows(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= band.width || id.y >= band.height) { return; }
  let w = i32(band.width);
  let row = id.y * band.width;
  let x = i32(id.x);
  let m = i32(band.mult);
  var t: array<vec4f, 5>;
  for (var k = 0; k < 5; k++) {
    t[k] = src[row + u32(clamp(x + (k - 2) * m, 0, w - 1))];
  }
  dst[row + id.x] = eaw(src[row + id.x], t);
}

@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn columns(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= band.width || id.y >= band.height) { return; }
  let w = band.width;
  let h = i32(band.height);
  let y = i32(id.y);
  let m = i32(band.mult);
  var t: array<vec4f, 5>;
  for (var k = 0; k < 5; k++) {
    t[k] = src[u32(clamp(y + (k - 2) * m, 0, h - 1)) * w + id.x];
  }
  let i = id.y * w + id.x;
  let coarse = eaw(src[i], t);
  let fine = dst[i];
  var out = values[i];
  if (band.luma.w != 0.0) {
    let detail = fine.x - coarse.x;
    out.x += band.luma.x * soft_threshold(detail, band.luma.y) - detail;
  }
  if (band.chroma.w != 0.0) {
    for (var c = 1; c < 4; c++) {
      let detail = fine[c] - coarse[c];
      out[c] += band.chroma.x * soft_threshold(detail, band.chroma.y) - detail;
    }
  }
  values[i] = out;
  dst[i] = coarse;
}
`;

/** Bytes of a `Band` uniform. */
const BAND_BYTES = 80;

export class GpuEqualizer {
  private readonly device: GPUDevice;
  private readonly rows: GPUComputePipeline;
  private readonly columns: GPUComputePipeline;

  private constructor(device: GPUDevice, rows: GPUComputePipeline, columns: GPUComputePipeline) {
    this.device = device;
    this.rows = rows;
    this.columns = columns;
  }

  /** The equalizer on `device`, or null if its shaders don't compile there. */
  static async create(device: GPUDevice): Promise<GpuEqualizer | null> {
    const pipelines = await compile(device, 'Equalizer', SHADER, ['rows', 'columns']);
    return pipelines && new GpuEqualizer(device, pipelines[0]!, pipelines[1]!);
  }

  /** Whether `pixels` fit the device's buffers. */
  fits(pixels: number): boolean {
    return pixels * 16 <= this.device.limits.maxStorageBufferBindingSize;
  }

  /** `values` (4 a pixel, `width × height`) through `step`'s bands. */
  async run(step: GpuEqualizerStep, width: number, height: number, values: Float32Array): Promise<Float32Array> {
    const { device } = this;
    const n = width * height;
    if (!this.fits(n)) throw new Error(`${width}×${height} is past the GPU's buffers`);
    if (!step.bands.length || !n) return values;
    const buffers = new Buffers(device);
    try {
      const output = buffers.storage(values, USAGE.COPY_SRC);
      const input = buffers.make(n * 16, USAGE.STORAGE | USAGE.COPY_DST);
      const tmp = buffers.make(n * 16, USAGE.STORAGE);
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(output, 0, input, 0, n * 16);
      const pass = encoder.beginComputePass();
      const [gx, gy] = [Math.ceil(width / WORKGROUP), Math.ceil(height / WORKGROUP)];
      for (const b of step.bands) {
        const data = new ArrayBuffer(BAND_BYTES);
        new Uint32Array(data).set([width, height, b.mult]);
        const f32 = new Float32Array(data);
        f32.set(b.luma, 4);
        f32.set(b.chroma, 8);
        f32.set([...step.filter, ...step.exp], 12);
        const uniform = buffers.uniform(data);
        pass.setPipeline(this.rows);
        pass.setBindGroup(0, bind(device, this.rows, [uniform, input, tmp]));
        pass.dispatchWorkgroups(gx, gy);
        pass.setPipeline(this.columns);
        pass.setBindGroup(0, bind(device, this.columns, [uniform, tmp, input, output]));
        pass.dispatchWorkgroups(gx, gy);
      }
      pass.end();
      return await readBack(device, encoder, buffers, output, n * 16);
    } finally {
      buffers.destroy();
    }
  }
}
