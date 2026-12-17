/**
 * Glow on the GPU (roadmap 2.8, its spatial stages): a round glow's bright pass
 * (`DetailJob` of kind `glow`, as `GlowOp::gpu` makes it) halved, blurred and added to
 * the image's part it reaches, with WebGPU compute. Rust compiles everything
 * (`GpuGlow`: levels, each octave's box passes and weight); the shaders mirror only
 * `Level::half`, the box blurs' running sums (one thread a row, then a column, summing
 * in order as `box_rows_rgb`/`box_cols_rgb` do) and `apply_from`'s bilinear sums
 * (`crates/pipeline/tests/gpu_detail_jobs.rs` has them in Rust, checked against the
 * developer). Streaks and motion glows stay on the CPU (their sums are in f64).
 *
 * Pixels are 3 floats, as the job gives them.
 */

import { Buffers, USAGE, bind, compile, readBack } from './compute';

/** `GpuGlow` in Rust. */
export interface GpuGlowStep {
  width: number;
  height: number;
  levels: number;
  /** `[x0, y0, x1, y1]` in the image. */
  patch: [number, number, number, number];
  offset: [number, number];
  octaves: { level: number; radii: number[]; norms: number[]; weight: [number, number, number] }[];
}

const WORKGROUP = 16;
const LINE_WORKGROUP = 64;

const SHADER = /* wgsl */ `
struct Params {
  // The level read (half: the one halved; rows, columns: the one blurred; spread: the
  // octave's, blurred).
  width: u32,
  height: u32,
  radius: u32,
  level: u32,
  // spread: the patch, and its first pixel's place in the bright pass.
  patch_width: u32,
  patch_height: u32,
  offset_x: u32,
  offset_y: u32,
  norm: f32,
  weight: vec4f,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

fn at(i: u32) -> vec3f {
  return vec3f(src[3u * i], src[3u * i + 1u], src[3u * i + 2u]);
}

fn put(i: u32, v: vec3f) {
  dst[3u * i] = v.x;
  dst[3u * i + 1u] = v.y;
  dst[3u * i + 2u] = v.z;
}

// \`Level::half\`: 2×2 averages.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn half(@builtin(global_invocation_id) id: vec3u) {
  let w = p.width / 2u;
  if (id.x >= w || id.y >= p.height / 2u) { return; }
  let a = 2u * id.y * p.width + 2u * id.x;
  let b = a + p.width;
  put(id.y * w + id.x, 0.25 * (at(a) + at(a + 1u) + at(b) + at(b + 1u)));
}

// \`box_rows_rgb\`: a running sum along each row, edges repeated.
@compute @workgroup_size(${LINE_WORKGROUP})
fn rows(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.height) { return; }
  let w = i32(p.width);
  let r = i32(p.radius);
  let row = id.x * p.width;
  var acc = vec3f(0.0);
  for (var i = -r; i <= r; i++) {
    acc += at(row + u32(clamp(i, 0, w - 1)));
  }
  for (var x = 0; x < w; x++) {
    put(row + u32(x), acc * p.norm);
    let add = at(row + u32(clamp(x + r + 1, 0, w - 1)));
    let sub = at(row + u32(clamp(x - r, 0, w - 1)));
    acc += add - sub;
  }
}

// \`box_cols_rgb\`: the same down each column.
@compute @workgroup_size(${LINE_WORKGROUP})
fn columns(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.width) { return; }
  let w = p.width;
  let h = i32(p.height);
  let r = i32(p.radius);
  var acc = vec3f(0.0);
  for (var i = -r; i <= r; i++) {
    acc += at(u32(clamp(i, 0, h - 1)) * w + id.x);
  }
  for (var y = 0; y < h; y++) {
    put(u32(y) * w + id.x, acc * p.norm);
    let add = at(u32(clamp(y + r + 1, 0, h - 1)) * w + id.x);
    let sub = at(u32(clamp(y - r, 0, h - 1)) * w + id.x);
    acc += add - sub;
  }
}

struct Place {
  i0: u32,
  i1: u32,
  t: f32,
}

// \`apply_from\`'s \`pos\`: where a pixel of the image falls in a level \`1 << level\` smaller.
fn place(k: u32, offset: u32, n: u32) -> Place {
  let d = f32(1u << p.level);
  let u = clamp((f32(offset + k) + 0.5) / d - 0.5, 0.0, f32(n - 1u));
  let i0 = u32(u);
  return Place(i0, min(i0 + 1u, n - 1u), u - f32(i0));
}

fn weighted(j: u32, i: u32) -> vec3f {
  return at(j * p.width + i) * p.weight.xyz;
}

// The octave, weighted and read bilinearly, added to the patch.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn spread(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.patch_width || id.y >= p.patch_height) { return; }
  let y = place(id.y, p.offset_y, p.height);
  let x = place(id.x, p.offset_x, p.width);
  let p0 = weighted(y.i0, x.i0);
  let a = p0 + (weighted(y.i1, x.i0) - p0) * y.t;
  let p1 = weighted(y.i0, x.i1);
  let b = p1 + (weighted(y.i1, x.i1) - p1) * y.t;
  let i = 3u * (id.y * p.patch_width + id.x);
  let out = vec3f(dst[i], dst[i + 1u], dst[i + 2u]);
  let v = out + (a + (b - a) * x.t);
  dst[i] = v.x;
  dst[i + 1u] = v.y;
  dst[i + 2u] = v.z;
}
`;

/** Bytes of a `Params` uniform. */
const PARAMS_BYTES = 64;

export class GpuGlow {
  private readonly device: GPUDevice;
  private readonly half: GPUComputePipeline;
  private readonly rows: GPUComputePipeline;
  private readonly columns: GPUComputePipeline;
  private readonly spread: GPUComputePipeline;

  private constructor(device: GPUDevice, pipelines: GPUComputePipeline[]) {
    this.device = device;
    [this.half, this.rows, this.columns, this.spread] = pipelines as [
      GPUComputePipeline,
      GPUComputePipeline,
      GPUComputePipeline,
      GPUComputePipeline,
    ];
  }

  /** Glow on `device`, or null if its shaders don't compile there. */
  static async create(device: GPUDevice): Promise<GpuGlow | null> {
    const pipelines = await compile(device, 'Glow', SHADER, ['half', 'rows', 'columns', 'spread']);
    return pipelines && new GpuGlow(device, pipelines);
  }

  /** Whether a bright pass of `pixels` fits the device's buffers. */
  fits(pixels: number): boolean {
    return pixels * 12 <= this.device.limits.maxStorageBufferBindingSize;
  }

  /** `patch` (3 a pixel, the image's part `step.patch`) with the glow of `bright` added. */
  async run(step: GpuGlowStep, bright: Float32Array, patch: Float32Array): Promise<Float32Array> {
    const { device } = this;
    const { width, height } = step;
    if (!this.fits(Math.max(width * height, patch.length / 3))) {
      throw new Error(`${width}×${height} is past the GPU's buffers`);
    }
    const [x0, y0, x1, y1] = step.patch;
    const [pw, ph] = [x1 - x0, y1 - y0];
    if (!pw || !ph) return patch;
    const buffers = new Buffers(device);
    try {
      const params = (fill: (u32: Uint32Array, f32: Float32Array) => void) => {
        const data = new ArrayBuffer(PARAMS_BYTES);
        fill(new Uint32Array(data), new Float32Array(data));
        return buffers.uniform(data);
      };
      const out = buffers.storage(patch, USAGE.COPY_SRC);
      const levels = [{ w: width, h: height, buffer: buffers.storage(bright, USAGE.COPY_SRC) }];
      const blurred = buffers.make(width * height * 12, USAGE.STORAGE | USAGE.COPY_DST);
      const tmp = buffers.make(width * height * 12, USAGE.STORAGE);
      const encoder = device.createCommandEncoder();
      let pass = encoder.beginComputePass();
      const dispatch = (
        pipeline: GPUComputePipeline,
        uniform: GPUBuffer,
        from: GPUBuffer,
        to: GPUBuffer,
        x: number,
        y = 1,
      ) => {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind(device, pipeline, [uniform, from, to]));
        pass.dispatchWorkgroups(x, y);
      };
      for (let k = 0; k < step.levels; k++) {
        const { w, h, buffer } = levels[k]!;
        const next = {
          w: Math.floor(w / 2),
          h: Math.floor(h / 2),
          buffer: buffers.make(Math.floor(w / 2) * Math.floor(h / 2) * 12, USAGE.STORAGE | USAGE.COPY_SRC),
        };
        dispatch(
          this.half,
          params((u) => u.set([w, h])),
          buffer,
          next.buffer,
          Math.ceil(next.w / WORKGROUP),
          Math.ceil(next.h / WORKGROUP),
        );
        levels.push(next);
      }
      for (const o of step.octaves) {
        const { w, h, buffer } = levels[o.level]!;
        if (!w || !h) continue;
        pass.end();
        encoder.copyBufferToBuffer(buffer, 0, blurred, 0, w * h * 12);
        pass = encoder.beginComputePass();
        for (const [i, radius] of o.radii.entries()) {
          const uniform = params((u, f) => {
            u.set([w, h, radius]);
            f[8] = o.norms[i]!;
          });
          dispatch(this.rows, uniform, blurred, tmp, Math.ceil(h / LINE_WORKGROUP));
          dispatch(this.columns, uniform, tmp, blurred, Math.ceil(w / LINE_WORKGROUP));
        }
        const uniform = params((u, f) => {
          u.set([w, h, 0, o.level, pw, ph, step.offset[0], step.offset[1]]);
          f.set(o.weight, 12);
        });
        dispatch(this.spread, uniform, blurred, out, Math.ceil(pw / WORKGROUP), Math.ceil(ph / WORKGROUP));
      }
      pass.end();
      return await readBack(device, encoder, buffers, out, pw * ph * 12);
    } finally {
      buffers.destroy();
    }
  }
}
