/**
 * Film grain on the GPU (roadmap 2.8, its spatial stages): a grain step's input
 * (`DetailJob` of kind `grain`, as `GrainOp::gpu` makes it) blurred, then multiplied
 * by the grain of a flat field, with WebGPU compute. Rust simulates the tile (cached per
 * setting) and compiles everything else (`GpuGrain`: the blur's kernel or box passes, the
 * tile's sampling and cells, per column and row); the shaders mirror only
 * `convolve_rows`/`convolve_cols`, `box_rows`/`box_cols` (one thread a row, then a
 * column, summing in order), `sample`'s and `detiled`'s sums and `apply`'s product
 * (`crates/pipeline/tests/gpu_detail_jobs.rs` has them in Rust, checked against the
 * developer). Within a level of the CPU on a GPU that fuses multiply-adds: used as it is.
 *
 * Pixels are 3 floats, as the job gives them.
 */

import { Buffers, USAGE, bind, compile, readBack } from './compute';

/** `GpuGrain` in Rust. */
export interface GpuGrainStep {
  width: number;
  height: number;
  kernel: number[];
  radii: number[];
  norms: number[];
  tile: number;
  planes: number;
  taps: number;
  xs: number[];
  wx: number[];
  ys: number[];
  wy: number[];
  cellsX: number;
  cellX: number[];
  cellWx: number[];
  cellY: number[];
  cellWy: number[];
  offsets: number[];
  colorfulness: number;
}

/** `NO_CELL` in Rust. */
const NO_CELL = 0xffffffff;

const WORKGROUP = 16;
const LINE_WORKGROUP = 64;

const SHADER = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  // The box pass's radius, or the kernel's length.
  radius: u32,
  norm: f32,
  tile: u32,
  planes: u32,
  taps: u32,
  cells_x: u32,
  colorfulness: f32,
  // Offsets into \`fs\` (f32 tables) and \`us\` (u32 tables).
  kernel: u32,
  wx: u32,
  wy: u32,
  cell_wx: u32,
  cell_wy: u32,
  xs: u32,
  ys: u32,
  cell_x: u32,
  cell_y: u32,
  offsets: u32,
  // 3, which a compiler can't fold into a multiply by a third as it would a literal.
  three: f32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@group(0) @binding(3) var<storage, read> fs: array<f32>;
@group(0) @binding(4) var<storage, read> us: array<u32>;
@group(0) @binding(5) var<storage, read> tiles: array<f32>;

const NO_CELL = ${NO_CELL}u;

fn at(i: u32) -> vec3f {
  return vec3f(src[3u * i], src[3u * i + 1u], src[3u * i + 2u]);
}

fn put(i: u32, v: vec3f) {
  dst[3u * i] = v.x;
  dst[3u * i + 1u] = v.y;
  dst[3u * i + 2u] = v.z;
}

// \`convolve_rows\`: the kernel along each row, edges repeated.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn kernel_rows(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.width || id.y >= p.height) { return; }
  let w = i32(p.width);
  let r = i32(p.radius / 2u);
  var acc = vec3f(0.0);
  for (var k = 0; k < i32(p.radius); k++) {
    let sx = clamp(i32(id.x) + k - r, 0, w - 1);
    acc += at(id.y * p.width + u32(sx)) * fs[p.kernel + u32(k)];
  }
  put(id.y * p.width + id.x, acc);
}

// \`convolve_cols\`: the same down each column.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn kernel_columns(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.width || id.y >= p.height) { return; }
  let h = i32(p.height);
  let r = i32(p.radius / 2u);
  var acc = vec3f(0.0);
  for (var k = 0; k < i32(p.radius); k++) {
    let sy = clamp(i32(id.y) + k - r, 0, h - 1);
    acc += at(u32(sy) * p.width + id.x) * fs[p.kernel + u32(k)];
  }
  put(id.y * p.width + id.x, acc);
}

// \`box_rows\`: a running sum along each row, edges repeated.
@compute @workgroup_size(${LINE_WORKGROUP})
fn box_rows(@builtin(global_invocation_id) id: vec3u) {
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

// \`box_cols\`: the same down each column.
@compute @workgroup_size(${LINE_WORKGROUP})
fn box_columns(@builtin(global_invocation_id) id: vec3u) {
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

// \`sample\` at (x, y) of plane \`plane\`, the tile shifted by (ox, oy).
fn sampled(plane: u32, x: u32, y: u32, ox: u32, oy: u32) -> f32 {
  let n = p.tile;
  let mask = n - 1u;
  let base = plane * n * n;
  var v = 0.0;
  for (var ky = 0u; ky < p.taps; ky++) {
    let weight = fs[p.wy + y * p.taps + ky];
    if (weight == 0.0) { continue; }
    let row = base + ((us[p.ys + y] + oy + ky) & mask) * n;
    var reduced = 0.0;
    for (var kx = 0u; kx < p.taps; kx++) {
      reduced += fs[p.wx + x * p.taps + kx] * tiles[row + ((us[p.xs + x] + ox + kx) & mask)];
    }
    v += weight * reduced;
  }
  return v;
}

// \`detiled\`: the cells reaching (x, y), cross-faded, keeping the grain's variance.
fn grain_at(plane: u32, x: u32, y: u32) -> f32 {
  var sum = 0.0;
  var squares = 0.0;
  for (var jy = 0u; jy < 2u; jy++) {
    let cy = us[p.cell_y + 2u * y + jy];
    if (cy == NO_CELL) { continue; }
    for (var jx = 0u; jx < 2u; jx++) {
      let cx = us[p.cell_x + 2u * x + jx];
      if (cx == NO_CELL) { continue; }
      let o = p.offsets + 2u * (cy * p.cells_x + cx);
      let v = sampled(plane, x, y, us[o], us[o + 1u]);
      let weight = fs[p.cell_wx + 2u * x + jx] * fs[p.cell_wy + 2u * y + jy];
      sum += weight * (v - 1.0);
      squares += weight * weight;
    }
  }
  return max(1.0 + sum / sqrt(max(squares, 1e-12)), 0.0);
}

// \`apply\`'s product: the blurred pixel (\`src\`) times its grain, into \`dst\`.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn grain(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.width || id.y >= p.height) { return; }
  let i = id.y * p.width + id.x;
  var px = at(i);
  if (p.planes == 1u) {
    px = px * grain_at(0u, id.x, id.y);
  } else {
    let k = p.colorfulness;
    let d = vec3f(grain_at(0u, id.x, id.y), grain_at(1u, id.x, id.y), grain_at(2u, id.x, id.y)) - 1.0;
    let mean = (d.x + d.y + d.z) / p.three;
    for (var c = 0; c < 3; c++) {
      px[c] *= max(1.0 + mean + (d[c] - mean) * k, 0.0);
    }
  }
  put(i, px);
}
`;

/** Bytes of a `Params` uniform. */
const PARAMS_BYTES = 80;

type Pipelines = Record<'kernelRows' | 'kernelColumns' | 'boxRows' | 'boxColumns' | 'grain', GPUComputePipeline>;

export class GpuGrain {
  private readonly device: GPUDevice;
  private readonly pipelines: Pipelines;

  private constructor(device: GPUDevice, pipelines: Pipelines) {
    this.device = device;
    this.pipelines = pipelines;
  }

  /** Film grain on `device`, or null if its shaders don't compile there. */
  static async create(device: GPUDevice): Promise<GpuGrain | null> {
    const names = ['kernel_rows', 'kernel_columns', 'box_rows', 'box_columns', 'grain'];
    const p = await compile(device, 'Grain', SHADER, names);
    return (
      p &&
      new GpuGrain(device, {
        kernelRows: p[0]!,
        kernelColumns: p[1]!,
        boxRows: p[2]!,
        boxColumns: p[3]!,
        grain: p[4]!,
      })
    );
  }

  /** Whether `pixels` fit the device's buffers. */
  fits(pixels: number): boolean {
    return pixels * 12 <= this.device.limits.maxStorageBufferBindingSize;
  }

  /** `values` (3 a pixel, `step.width × step.height`), blurred and grainy. */
  async run(step: GpuGrainStep, tiles: Float32Array, values: Float32Array): Promise<Float32Array> {
    const { device, pipelines } = this;
    const { width, height } = step;
    const n = width * height;
    if (!this.fits(n)) throw new Error(`${width}×${height} is past the GPU's buffers`);
    if (!n) return values;
    // The tables, packed: f32 ones, then u32 ones, each at an offset the shaders get.
    const floats = [step.kernel, step.wx, step.wy, step.cellWx, step.cellWy];
    const ints = [step.xs, step.ys, step.cellX, step.cellY, step.offsets];
    const at = (lists: number[][]) => lists.map((_, i) => lists.slice(0, i).reduce((s, l) => s + l.length, 0));
    const [kernel, wx, wy, cellWx, cellWy] = at(floats);
    const [xs, ys, cellX, cellY, offsets] = at(ints);
    const buffers = new Buffers(device);
    try {
      const image = buffers.storage(values, USAGE.COPY_SRC);
      const tmp = buffers.make(n * 12, USAGE.STORAGE | USAGE.COPY_SRC);
      const fs = buffers.storage(Float32Array.from(floats.flat()));
      const us = buffers.make(ints.reduce((s, l) => s + l.length, 0) * 4, USAGE.STORAGE | USAGE.COPY_DST);
      const u32 = Uint32Array.from(ints.flat());
      if (u32.length) device.queue.writeBuffer(us, 0, u32);
      const tileBuffer = buffers.storage(tiles);
      const uniform = (radius: number, norm: number) => {
        const data = new ArrayBuffer(PARAMS_BYTES);
        const u = new Uint32Array(data);
        const f = new Float32Array(data);
        u.set([width, height, radius]);
        f[3] = norm;
        u.set([step.tile, step.planes, step.taps, step.cellsX], 4);
        f[8] = step.colorfulness;
        u.set([kernel!, wx!, wy!, cellWx!, cellWy!, xs!, ys!, cellX!, cellY!, offsets!], 9);
        f[19] = 3;
        return buffers.uniform(data);
      };
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      const [gx, gy] = [Math.ceil(width / WORKGROUP), Math.ceil(height / WORKGROUP)];
      // Each entry point's bindings: a buffer it doesn't use isn't in its layout.
      const run = (
        pipeline: GPUComputePipeline,
        params: GPUBuffer,
        from: GPUBuffer,
        to: GPUBuffer,
        groups: [number, number],
        tables: 'none' | 'kernel' | 'all',
      ) => {
        pass.setPipeline(pipeline);
        const rest = tables === 'all' ? [fs, us, tileBuffer] : tables === 'kernel' ? [fs] : [];
        pass.setBindGroup(0, bind(device, pipeline, [params, from, to, ...rest]));
        pass.dispatchWorkgroups(...groups);
      };
      // The blur, from `image` back into it.
      if (step.kernel.length) {
        const params = uniform(step.kernel.length, 0);
        run(pipelines.kernelRows, params, image, tmp, [gx, gy], 'kernel');
        run(pipelines.kernelColumns, params, tmp, image, [gx, gy], 'kernel');
      }
      step.radii.forEach((radius, i) => {
        const params = uniform(radius, step.norms[i]!);
        run(pipelines.boxRows, params, image, tmp, [Math.ceil(height / LINE_WORKGROUP), 1], 'none');
        run(pipelines.boxColumns, params, tmp, image, [Math.ceil(width / LINE_WORKGROUP), 1], 'none');
      });
      run(pipelines.grain, uniform(0, 0), image, tmp, [gx, gy], 'all');
      pass.end();
      return await readBack(device, encoder, buffers, tmp, n * 12);
    } finally {
      buffers.destroy();
    }
  }
}
