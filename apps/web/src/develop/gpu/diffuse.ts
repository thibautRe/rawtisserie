/**
 * Diffuse or sharpen on the GPU (roadmap 2.8, its spatial stages): a diffuse step's
 * planes (`DiffuseJob`) diffused with WebGPU compute shaders, for the developer's display.
 * Rust compiles the step (`DiffuseOp::gpu`, `GpuDiffuse`); the shaders mirror only the
 * per-pixel arithmetic of `ops/diffuse.rs`: `decompose` (the à-trous B-spline, a vertical
 * then a horizontal pass, each clamped at 0) and `Kernels::chunk` (a band's four
 * operators over its 3×3 neighbourhoods, its energy, the inpainting mask), in the same
 * order. GPUs may fuse multiply-adds and iterations compound it, so it isn't the CPU's
 * bytes on every GPU (a level off at most): used as it is, exports included.
 *
 * One channel at a time through the same buffers: the plane, a column pass's output,
 * the low pass ping-ponged, and a detail band per scale.
 */

/** A diffuse step compiled for the GPU (`GpuDiffuse` in Rust). */
export interface GpuDiffuseStep {
  /** 0: nothing to do. */
  iterations: number;
  /** Finest first. */
  bands: { mult: number; abcd: number[]; strength: number; regularization: number }[];
  anisotropy: number[];
  isotropic: number[];
  gradient: number[];
  varianceThreshold: number;
  filter: number[];
  /** `fast_exp`'s 1.0 bits and slope, as floats. */
  exp: [number, number];
}

const WORKGROUP = 16;

const SHADER = /* wgsl */ `
struct Step {
  width: u32,
  height: u32,
  mult: u32,
  masked: u32,
  abcd: vec4f,
  anisotropy: vec4f,
  isotropic: vec4f,
  gradient: vec4f,
  strength: f32,
  regularization: f32,
  variance_threshold: f32,
  exp_one: f32,
  exp_slope: f32,
  f0: f32,
  f1: f32,
  f2: f32,
  f3: f32,
  f4: f32,
}

@group(0) @binding(0) var<uniform> step: Step;
// decompose_v: the input; decompose_h: the column pass; band: the detail band.
@group(0) @binding(1) var<storage, read> src: array<f32>;
// decompose_h: the input (detail = input − low pass); band: the low pass.
@group(0) @binding(2) var<storage, read> src2: array<f32>;
// decompose_v: the column pass; decompose_h: the low pass; band: the band rebuilt.
@group(0) @binding(3) var<storage, read_write> dst: array<f32>;
// decompose_h: the detail band.
@group(0) @binding(4) var<storage, read_write> dst2: array<f32>;
// band: the inpainting mask (1 inside), when \`step.masked\`.
@group(0) @binding(5) var<storage, read> mask: array<u32>;

fn row_at(y: i32) -> u32 {
  return u32(clamp(y, 0, i32(step.height) - 1));
}

fn col_at(x: i32) -> u32 {
  return u32(clamp(x, 0, i32(step.width) - 1));
}

// \`decompose\`'s column pass: the 5-tap B-spline down the rows, taps \`mult\` apart.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn decompose_v(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= step.width || id.y >= step.height) { return; }
  let w = step.width;
  let y = i32(id.y);
  let m = i32(step.mult);
  let v = step.f0 * src[row_at(y - 2 * m) * w + id.x]
    + step.f1 * src[row_at(y - m) * w + id.x]
    + step.f2 * src[row_at(y) * w + id.x]
    + step.f3 * src[row_at(y + m) * w + id.x]
    + step.f4 * src[row_at(y + 2 * m) * w + id.x];
  dst[id.y * w + id.x] = max(v, 0.0);
}

// Its row pass, and the detail: input − low pass.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn decompose_h(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= step.width || id.y >= step.height) { return; }
  let w = step.width;
  let row = id.y * w;
  let x = i32(id.x);
  let m = i32(step.mult);
  let v = max(
    step.f0 * src[row + col_at(x - 2 * m)]
      + step.f1 * src[row + col_at(x - m)]
      + step.f2 * src[row + col_at(x)]
      + step.f3 * src[row + col_at(x + m)]
      + step.f4 * src[row + col_at(x + 2 * m)],
    0.0,
  );
  dst[row + id.x] = v;
  dst2[row + id.x] = src2[row + id.x] - v;
}

// \`fast_exp\`: Ansel's \`dt_fast_expf\`.
fn fast_exp(x: f32) -> f32 {
  let y = step.exp_one + max(x, -100.0) * step.exp_slope;
  return bitcast<f32>(u32(max(i32(y), 0)));
}

// A neighbourhood's sums (\`SumsChunk\`) and its gradient's orientation (\`orientation_of\`).
struct Sums {
  cross: f32,
  corners: f32,
  vertical: f32,
  horizontal: f32,
  center: f32,
  cc: f32,
  ss: f32,
  cs: f32,
  magnitude: f32,
}

fn sums(t: array<f32, 9>) -> Sums {
  var s: Sums;
  s.cross = t[0] - t[2] - t[6] + t[8];
  s.corners = t[0] + t[2] + t[6] + t[8];
  s.vertical = t[1] + t[7];
  s.horizontal = t[3] + t[5];
  s.center = t[4];
  let gx = (t[7] - t[1]) * 0.5;
  let gy = (t[5] - t[3]) * 0.5;
  let magnitude = sqrt(gx * gx + gy * gy);
  let nonzero = select(0.0, 1.0, magnitude != 0.0);
  let inv = 1.0 / (magnitude + (1.0 - nonzero));
  let c = gx * inv + (1.0 - nonzero);
  let sn = gy * inv;
  s.cc = c * c;
  s.ss = sn * sn;
  s.cs = c * sn;
  s.magnitude = magnitude;
  return s;
}

// Operator k's derivative (\`add_isotropic\`, \`add_anisotropic\`).
fn derivative(k: u32, n: Sums, o: Sums) -> f32 {
  if (step.isotropic[k] != 0.0) {
    return 0.25 * n.corners + 0.5 * (n.vertical + n.horizontal) - 3.0 * n.center;
  }
  let c2 = fast_exp(-o.magnitude * step.anisotropy[k]);
  var a00: f32;
  var a11: f32;
  var a01: f32;
  if (step.gradient[k] != 0.0) {
    a00 = c2 * o.cc + o.ss;
    a11 = o.cc + c2 * o.ss;
    a01 = (1.0 - c2) * o.cs;
  } else {
    a00 = o.cc + c2 * o.ss;
    a11 = c2 * o.cc + o.ss;
    a01 = (c2 - 1.0) * o.cs;
  }
  return 0.5 * a01 * n.cross + a11 * n.vertical + a00 * n.horizontal - 2.0 * (a00 + a11) * n.center;
}

// \`diffuse_band\`: one band rebuilt, \`max(0, LF + HF·strength + update / energy)\`.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn band(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= step.width || id.y >= step.height) { return; }
  let w = step.width;
  let m = i32(step.mult);
  let x = i32(id.x);
  let y = i32(id.y);
  let rows = array<u32, 3>(row_at(y - m) * w, id.y * w, row_at(y + m) * w);
  let cols = array<u32, 3>(col_at(x - m), id.x, col_at(x + m));
  var l: array<f32, 9>;
  var h: array<f32, 9>;
  var energy = 0.0;
  for (var t = 0u; t < 9u; t++) {
    let i = rows[t / 3u] + cols[t % 3u];
    l[t] = src2[i];
    h[t] = src[i];
    let q = h[t] / max(l[t], 1e-8);
    energy += q * q;
  }
  energy = max(step.variance_threshold + energy * step.regularization, 1e-8);
  let lows = sums(l);
  let details = sums(h);
  var update = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let speed = step.abcd[k];
    if (speed == 0.0) { continue; }
    // 0 and 1 act on the low pass, 2 and 3 on the detail; 0 and 2 follow the low
    // pass's gradient, 1 and 3 the detail's.
    var n = details;
    if (k < 2u) { n = lows; }
    var o = details;
    if (k % 2u == 0u) { o = lows; }
    update += speed * derivative(k, n, o);
  }
  let i = id.y * w + id.x;
  var out = max(details.center * step.strength + update / energy + lows.center, 0.0);
  if (step.masked != 0u && mask[i] == 0u) {
    out = max(details.center + lows.center, 0.0);
  }
  dst[i] = out;
}
`;

/** `GPUBufferUsage`'s flags and `MAP_READ_MODE` (TypeScript's DOM types lack the constants). */
const USAGE = { MAP_READ: 0x1, COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 } as const;
const MAP_READ_MODE = 0x1;

/** Bytes of a `Step` uniform. */
const STEP_BYTES = 128;

export class GpuDiffuser {
  private readonly decomposeV: GPUComputePipeline;
  private readonly decomposeH: GPUComputePipeline;
  private readonly band: GPUComputePipeline;

  readonly device: GPUDevice;
  /** False once the device is lost (a driver reset, the GPU process gone). */
  usable = true;

  private constructor(device: GPUDevice, pipelines: GPUComputePipeline[]) {
    this.device = device;
    [this.decomposeV, this.decomposeH, this.band] = pipelines as [
      GPUComputePipeline,
      GPUComputePipeline,
      GPUComputePipeline,
    ];
  }

  /** A diffuser on this machine's GPU, or null without WebGPU. */
  static async create(): Promise<GpuDiffuser | null> {
    const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
    const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxBufferSize: adapter.limits.maxBufferSize,
      },
    });
    device.addEventListener('uncapturederror', (e) => console.error('WebGPU:', e.error.message));
    const module = device.createShaderModule({ code: SHADER });
    const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
    if (errors.length) {
      console.error('Diffuse shaders:', errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
      device.destroy();
      return null;
    }
    // Compiled now, not on the first photo's first diffuse step.
    const pipelines = await Promise.all(
      ['decompose_v', 'decompose_h', 'band'].map((entryPoint) =>
        device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
      ),
    );
    const diffuser = new GpuDiffuser(device, pipelines);
    // Unusable once the device is lost.
    void device.lost.then(() => {
      diffuser.usable = false;
    });
    return diffuser;
  }

  /** What the GPU is, for diagnostics. */
  static async describe(): Promise<string | null> {
    const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
    const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
    return adapter ? `${adapter.info.vendor} ${adapter.info.architecture} ${adapter.info.description}`.trim() : null;
  }

  /** Whether planes of `pixels` fit the device's buffers. */
  fits(pixels: number): boolean {
    return pixels * 4 <= this.device.limits.maxStorageBufferBindingSize;
  }

  /**
   * The step run on `planes` (each `width × height`, as `DiffuseJob.takePlane` gives
   * them, at the reference level), with the inpainting `mask` (1 inside) if it has one.
   */
  async run(
    step: GpuDiffuseStep,
    width: number,
    height: number,
    planes: Float32Array[],
    mask?: Uint8Array,
  ): Promise<Float32Array[]> {
    if (!step.iterations) return planes;
    const { device } = this;
    const n = width * height;
    if (!this.fits(n)) throw new Error(`${width}×${height} is past the GPU's buffers`);
    const scales = step.bands.length;
    const created: GPUBuffer[] = [];
    const buffer = (size: number, usage: number) => {
      const b = device.createBuffer({ size, usage });
      created.push(b);
      return b;
    };
    const STORAGE = USAGE.STORAGE;
    const plane = buffer(n * 4, STORAGE | USAGE.COPY_DST | USAGE.COPY_SRC);
    const column = buffer(n * 4, STORAGE);
    let low = buffer(n * 4, STORAGE);
    let other = buffer(n * 4, STORAGE);
    const hf = step.bands.map(() => buffer(n * 4, STORAGE));
    const maskBuffer = buffer(mask ? n * 4 : 4, STORAGE | USAGE.COPY_DST);
    if (mask) device.queue.writeBuffer(maskBuffer, 0, Uint32Array.from(mask));
    const readback = buffer(n * 4 * planes.length, USAGE.MAP_READ | USAGE.COPY_DST);

    // Each band's constants (the decomposition reads its `mult` and the filter).
    const uniforms = step.bands.map((b) => {
      const data = new ArrayBuffer(STEP_BYTES);
      const u32 = new Uint32Array(data);
      const f32 = new Float32Array(data);
      u32.set([width, height, b.mult, mask ? 1 : 0]);
      f32.set(b.abcd, 4);
      f32.set(step.anisotropy, 8);
      f32.set(step.isotropic, 12);
      f32.set(step.gradient, 16);
      f32.set([b.strength, b.regularization, step.varianceThreshold, step.exp[0], step.exp[1], ...step.filter], 20);
      const u = buffer(STEP_BYTES, USAGE.UNIFORM | USAGE.COPY_DST);
      device.queue.writeBuffer(u, 0, data);
      return u;
    });

    // Bind groups by their buffers: the low pass ping-pongs, so there are a few of each.
    const groups = new Map<string, GPUBindGroup>();
    const ids = new Map<GPUBuffer, number>();
    const idOf = (b: GPUBuffer) => ids.get(b) ?? (ids.set(b, ids.size), ids.size - 1);
    const group = (pipeline: GPUComputePipeline, s: number, entries: [number, GPUBuffer][]) => {
      const key = `${pipeline === this.band ? 'b' : pipeline === this.decomposeV ? 'v' : 'h'}${s}:${entries.map(([i, b]) => `${i}=${idOf(b)}`).join(',')}`;
      let g = groups.get(key);
      if (!g) {
        g = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uniforms[s]! } },
            ...entries.map(([binding, b]) => ({ binding, resource: { buffer: b } })),
          ],
        });
        groups.set(key, g);
      }
      return g;
    };
    const [gx, gy] = [Math.ceil(width / WORKGROUP), Math.ceil(height / WORKGROUP)];
    const dispatch = (pass: GPUComputePassEncoder, pipeline: GPUComputePipeline, g: GPUBindGroup) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, g);
      pass.dispatchWorkgroups(gx, gy);
    };
    /** `decompose(input → hf[s], lf)`. */
    const decompose = (pass: GPUComputePassEncoder, s: number, input: GPUBuffer, lf: GPUBuffer) => {
      dispatch(
        pass,
        this.decomposeV,
        group(this.decomposeV, s, [
          [1, input],
          [3, column],
        ]),
      );
      dispatch(
        pass,
        this.decomposeH,
        group(this.decomposeH, s, [
          [1, column],
          [2, input],
          [3, lf],
          [4, hf[s]!],
        ]),
      );
    };

    try {
      for (const [c, p] of planes.entries()) {
        device.queue.writeBuffer(plane, 0, p as Float32Array<ArrayBuffer>);
        for (let it = 0; it < step.iterations; it++) {
          // One iteration per submission: long command buffers can trip the GPU's watchdog.
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          // `wavelets`: decompose, then rebuild from the coarsest band down.
          decompose(pass, 0, plane, low);
          for (let s = 1; s < scales; s++) {
            decompose(pass, s, low, other);
            [low, other] = [other, low];
          }
          for (let s = scales - 1; s >= 0; s--) {
            const out = s === 0 ? plane : other;
            const entries: [number, GPUBuffer][] = [
              [1, hf[s]!],
              [2, low],
              [3, out],
              // Read only when masked, but bound either way.
              [5, maskBuffer],
            ];
            dispatch(pass, this.band, group(this.band, s, entries));
            if (s !== 0) [low, other] = [other, low];
          }
          pass.end();
          if (it === step.iterations - 1) encoder.copyBufferToBuffer(plane, 0, readback, c * n * 4, n * 4);
          device.queue.submit([encoder.finish()]);
        }
      }
      await readback.mapAsync(MAP_READ_MODE);
      const all = new Float32Array(readback.getMappedRange().slice(0));
      readback.unmap();
      return planes.map((_, c) => all.subarray(c * n, (c + 1) * n));
    } finally {
      for (const b of created) b.destroy();
    }
  }
}
