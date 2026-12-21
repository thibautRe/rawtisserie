/**
 * Raw denoise's networks on the GPU (roadmap 2.8, after 3.5): a tile's U-Nets run with
 * WebGPU compute shaders, everything else of the tile (σ map, binning, the coarse
 * guide, the low band's anchor) on the CPU (`denoise::TileRun`, which asks for each net
 * in turn: `DenoiseRunner.start`). Rust describes the nets (`nn::Model::gpu`): every
 * convolution as offsets into the model's weights, uploaded once per model.
 *
 * The shader mirrors only `nn.rs`'s per-pixel arithmetic: a convolution starts from its
 * bias and adds `w · x` in (input channel, row, column) order, zeros past the edges as
 * `conv3_rows` reads them; GELU is `0.5 · x · (1 + fast_erf(x / √2))` with Eigen's
 * rational `erf`, its coefficients sent from Rust (`ERF_P`, `ERF_Q`). GPUs may fuse
 * multiply-adds, so it isn't the CPU's bytes on every GPU (a few values a level off in a
 * render): the tiles are used as they are, kept and exported.
 *
 * Each layer is its own submit (in bands of rows when it's a long one, so no dispatch
 * runs for seconds), and a tensor is destroyed once the last layer reading it is
 * submitted: at most a level's few tensors are alive at once.
 *
 * Only WebGPU's API, given (`create`), so whatever has one can use it: the browser's
 * denoise pool (`develop/denoisePool.ts`) today, a server with a GPU later (Node through
 * Dawn's bindings, Deno or Bun natively: roadmap 2.8).
 */
import type { DenoiseRunner } from '../wasm/pipeline.js';

/** A tile to denoise, as `DenoiseTile` gives it (`DenoiseRunner.run`'s arguments). */
export interface GpuTile {
  core: Uint32Array;
  size: number;
  xtrans: boolean;
  noise: Float32Array;
  planes: Float32Array;
}

/** The GPU couldn't run a net (out of memory, past its buffers, lost): the CPU can. */
export class GpuDenoiseError extends Error {}

/** One convolution of a net (`nn::Conv`): offsets into the weights, in floats. */
export interface GpuConv {
  w: number;
  b: number;
  outCh: number;
  inCh: number;
  k: number;
}

/** One U-Net (`nn::Unet`). */
export interface GpuUnet {
  base: number;
  depth: number;
  inCh: number;
  outCh: number;
  enc1: GpuConv[];
  enc2: GpuConv[];
  down: GpuConv[];
  bot1: GpuConv;
  bot2: GpuConv;
  /** From the deepest level up. */
  up: GpuConv[];
  dec1: GpuConv[];
  dec2: GpuConv[];
  head: GpuConv;
}

/** A model's nets (`nn::GpuModel`, `DenoiseRunner.gpu`). */
export interface GpuModel {
  fine: GpuUnet;
  coarse: GpuUnet | null;
  erfP: number[];
  erfQ: number[];
  frac1Sqrt2: number;
}

/** Output channels per invocation. */
const OC_BLOCK = 8;
const WORKGROUP = 8;
/**
 * The 3×3 convolutions (most of the work): a workgroup of `TILE × TILE` invocations
 * computes `TILE·PX × TILE` pixels of `OC3` output channels, `PX` along each row per
 * invocation, from the input patch and the weights it loads into workgroup memory one
 * input channel at a time.
 */
const TILE = 16;
const PX = 2;
const OC3 = 8;
/** Multiply-adds per submit, about: a band of rows past it is split off. */
const SUBMIT_MACS = 4e9;

const SHADER = /* wgsl */ `
struct Conv {
  w_off: u32,
  b_off: u32,
  in_ch: u32,
  out_ch: u32,
  k: u32,
  stride: u32,
  pad: u32,
  gelu: u32,
  in_w: u32,
  in_h: u32,
  out_w: u32,
  out_h: u32,
  // Channels read from \`a\`; the rest from \`b\`, at half its resolution (nearest).
  in_ch_a: u32,
  y0: u32,
  frac_1_sqrt_2: f32,
  _pad: u32,
  erf_p0: vec4f,
  erf_p1: vec4f,
  erf_q0: vec4f,
  erf_q1: vec4f,
}

@group(0) @binding(0) var<uniform> cv: Conv;
@group(0) @binding(1) var<storage, read> weights: array<f32>;
@group(0) @binding(2) var<storage, read> a: array<f32>;
@group(0) @binding(3) var<storage, read> b: array<f32>;
@group(0) @binding(4) var<storage, read_write> out: array<f32>;

// \`nn::fast_erf\`.
fn fast_erf(v: f32) -> f32 {
  let x = clamp(v, -4.0, 4.0);
  let x2 = x * x;
  var p = cv.erf_p0.x;
  p = p * x2 + cv.erf_p0.y;
  p = p * x2 + cv.erf_p0.z;
  p = p * x2 + cv.erf_p0.w;
  p = p * x2 + cv.erf_p1.x;
  p = p * x2 + cv.erf_p1.y;
  p = p * x2 + cv.erf_p1.z;
  var q = cv.erf_q0.x;
  q = q * x2 + cv.erf_q0.y;
  q = q * x2 + cv.erf_q0.z;
  q = q * x2 + cv.erf_q0.w;
  q = q * x2 + cv.erf_q1.x;
  return x * p / q;
}

// The input at (channel, row, column), 0 past the edges.
fn input_at(ic: u32, iy: i32, ix: i32) -> f32 {
  if (iy < 0 || ix < 0 || iy >= i32(cv.in_h) || ix >= i32(cv.in_w)) { return 0.0; }
  if (ic < cv.in_ch_a) {
    return a[(ic * cv.in_h + u32(iy)) * cv.in_w + u32(ix)];
  }
  let bw = cv.in_w / 2u;
  let bh = cv.in_h / 2u;
  return b[((ic - cv.in_ch_a) * bh + u32(iy >> 1u)) * bw + u32(ix >> 1u)];
}

const PW = ${TILE * PX + 2}u;
const PH = ${TILE + 2}u;
var<workgroup> tile_in: array<f32, ${(TILE * PX + 2) * (TILE + 2)}>;
var<workgroup> taps: array<f32, ${OC3 * 9}>;

// A 3×3 convolution, stride 1, zero padding, tiled (see TILE in denoise.ts): the same sums,
// in the same order, as conv.
@compute @workgroup_size(${TILE}, ${TILE})
fn conv3(
  @builtin(workgroup_id) wg: vec3u,
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(local_invocation_index) li: u32,
) {
  let x0 = wg.x * ${TILE * PX}u;
  let y0 = wg.y * ${TILE}u + cv.y0;
  let oc0 = wg.z * ${OC3}u;
  let n = min(${OC3}u, cv.out_ch - oc0);
  var acc: array<array<f32, ${OC3}>, ${PX}>;
  for (var o = 0u; o < ${OC3}u; o++) {
    let bias = select(0.0, weights[cv.b_off + oc0 + min(o, n - 1u)], o < n);
    for (var p = 0u; p < ${PX}u; p++) { acc[p][o] = bias; }
  }
  let wstride = cv.in_ch * 9u;
  for (var ic = 0u; ic < cv.in_ch; ic++) {
    for (var i = li; i < PW * PH; i += ${TILE * TILE}u) {
      tile_in[i] = input_at(ic, i32(y0 + i / PW) - 1, i32(x0 + i % PW) - 1);
    }
    if (li < ${OC3 * 9}u) {
      let o = li / 9u;
      taps[li] = select(0.0, weights[cv.w_off + (oc0 + min(o, n - 1u)) * wstride + ic * 9u + li % 9u], o < n);
    }
    workgroupBarrier();
    for (var ky = 0u; ky < 3u; ky++) {
      for (var kx = 0u; kx < 3u; kx++) {
        let row = (lid.y + ky) * PW + lid.x * ${PX}u + kx;
        for (var p = 0u; p < ${PX}u; p++) {
          let x = tile_in[row + p];
          for (var o = 0u; o < ${OC3}u; o++) {
            acc[p][o] = acc[p][o] + taps[o * 9u + ky * 3u + kx] * x;
          }
        }
      }
    }
    workgroupBarrier();
  }
  let oy = y0 + lid.y;
  if (oy >= cv.out_h) { return; }
  let plane = cv.out_w * cv.out_h;
  for (var p = 0u; p < ${PX}u; p++) {
    let ox = x0 + lid.x * ${PX}u + p;
    if (ox >= cv.out_w) { continue; }
    for (var o = 0u; o < n; o++) {
      var v = acc[p][o];
      if (cv.gelu != 0u) {
        v = 0.5 * v * (1.0 + fast_erf(v * cv.frac_1_sqrt_2));
      }
      out[(oc0 + o) * plane + oy * cv.out_w + ox] = v;
    }
  }
}

@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn conv(@builtin(global_invocation_id) id: vec3u) {
  let ox = id.x;
  let oy = id.y + cv.y0;
  if (ox >= cv.out_w || oy >= cv.out_h) { return; }
  let oc0 = id.z * ${OC_BLOCK}u;
  let n = min(${OC_BLOCK}u, cv.out_ch - oc0);
  var acc: array<f32, ${OC_BLOCK}>;
  for (var o = 0u; o < n; o++) {
    acc[o] = weights[cv.b_off + oc0 + o];
  }
  let k = cv.k;
  let wstride = cv.in_ch * k * k;
  let x0 = i32(ox * cv.stride) - i32(cv.pad);
  let y0 = i32(oy * cv.stride) - i32(cv.pad);
  for (var ic = 0u; ic < cv.in_ch; ic++) {
    for (var ky = 0u; ky < k; ky++) {
      for (var kx = 0u; kx < k; kx++) {
        let x = input_at(ic, y0 + i32(ky), x0 + i32(kx));
        let wi = cv.w_off + oc0 * wstride + (ic * k + ky) * k + kx;
        for (var o = 0u; o < n; o++) {
          acc[o] = acc[o] + weights[wi + o * wstride] * x;
        }
      }
    }
  }
  let plane = cv.out_w * cv.out_h;
  let at = oy * cv.out_w + ox;
  for (var o = 0u; o < n; o++) {
    var v = acc[o];
    if (cv.gelu != 0u) {
      v = 0.5 * v * (1.0 + fast_erf(v * cv.frac_1_sqrt_2));
    }
    out[(oc0 + o) * plane + at] = v;
  }
}
`;

/** GPUBufferUsage and GPUMapMode, which TypeScript's DOM library doesn't declare. */
const USAGE = { MAP_READ: 0x1, COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 } as const;
const MAP_READ_MODE = 0x1;
const CONV_BYTES = 128;

/** A tensor on the GPU: `channels` planes of `width × height`. */
interface Tensor {
  buffer: GPUBuffer;
  channels: number;
  width: number;
  height: number;
}

export class GpuDenoiser {
  readonly device: GPUDevice;
  private readonly pipeline: GPUComputePipeline;
  private readonly pipeline3: GPUComputePipeline;
  /** Bound for `b` when a layer reads one input only. */
  private readonly empty: GPUBuffer;
  private model: { id: string; nets: GpuModel; weights: GPUBuffer } | null = null;
  /** False once the device is lost (a driver reset, the GPU process gone). */
  usable = true;

  private constructor(device: GPUDevice, [pipeline, pipeline3]: GPUComputePipeline[]) {
    this.device = device;
    this.pipeline = pipeline!;
    this.pipeline3 = pipeline3!;
    this.empty = device.createBuffer({ size: 16, usage: USAGE.STORAGE });
  }

  /** Marks it unusable once its device is lost. */
  private watchDevice() {
    void this.device.lost.then(() => {
      this.usable = false;
    });
  }

  /** A denoiser on `gpu`'s (the browser's `navigator.gpu` by default), or null without one. */
  static async create(gpu?: GPU): Promise<GpuDenoiser | null> {
    gpu ??= typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { gpu?: GPU }).gpu;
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
      console.error('Denoise shader:', errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
      device.destroy();
      return null;
    }
    const pipelines = await Promise.all(
      ['conv', 'conv3'].map((entryPoint) =>
        device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
      ),
    );
    const denoiser = new GpuDenoiser(device, pipelines);
    denoiser.watchDevice();
    return denoiser;
  }

  /** The model to run (`DenoiseRunner.gpu` and `.weights`), under its id. */
  load(id: string, nets: GpuModel, weights: Float32Array) {
    if (this.model?.id === id) return;
    this.model?.weights.destroy();
    this.model = null;
    const buffer = this.device.createBuffer({ size: weights.byteLength, usage: USAGE.STORAGE | USAGE.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, weights as Float32Array<ArrayBuffer>);
    this.model = { id, nets, weights: buffer };
  }

  get modelId(): string | null {
    return this.model?.id ?? null;
  }

  /**
   * A tile denoised with `runner`'s model (its id: `id`), the nets here and the rest on
   * the CPU (`DenoiseRunner.start`): what `DenoiseRunner.run` gives, a few values off.
   * Throws a `GpuDenoiseError` when the GPU can't.
   */
  async denoiseTile(id: string, runner: DenoiseRunner, tile: GpuTile): Promise<Float32Array> {
    if (!this.usable) throw new GpuDenoiseError('The GPU was lost');
    if (this.modelId !== id) this.load(id, JSON.parse(runner.gpu) as GpuModel, runner.weights);
    const steps = runner.start(tile.core, tile.size, tile.xtrans, tile.noise, tile.planes);
    try {
      for (let next = steps.next(); next; next = steps.next()) {
        const [coarse, w, h] = next;
        let head: Float32Array;
        try {
          head = await this.forward(coarse === 1, steps.input(), w!, h!);
        } catch (err) {
          throw new GpuDenoiseError(err instanceof Error ? err.message : String(err));
        }
        steps.give(head);
      }
    } catch (err) {
      steps.free();
      throw err;
    }
    return steps.finish();
  }

  /** Whether a `width × height` input fits the device's buffers for this net. */
  fits(net: GpuUnet, width: number, height: number): boolean {
    const plane = width * height * 4;
    const largest = Math.max(net.inCh, net.base, net.outCh) * plane;
    return largest <= this.device.limits.maxStorageBufferBindingSize && largest <= this.device.limits.maxBufferSize;
  }

  /**
   * One net on planar `input` (`width × height`, its input channels): its head, as
   * `nn::Model::forward` gives it without `residual`.
   */
  async forward(coarse: boolean, input: Float32Array, width: number, height: number): Promise<Float32Array> {
    const model = this.model;
    if (!model) throw new Error('No denoise model loaded');
    const net = coarse ? model.nets.coarse : model.nets.fine;
    if (!net) throw new Error('The model has no coarse net');
    if (!this.fits(net, width, height)) throw new Error(`${width}×${height} is past the GPU's buffers`);
    const { device } = this;
    const live = new Set<GPUBuffer>();
    const tensor = (channels: number, w: number, h: number, usage = 0): Tensor => {
      const buffer = device.createBuffer({ size: channels * w * h * 4, usage: USAGE.STORAGE | usage });
      live.add(buffer);
      return { buffer, channels, width: w, height: h };
    };
    const free = (...ts: Tensor[]) => {
      for (const t of ts) {
        t.buffer.destroy();
        live.delete(t.buffer);
      }
    };
    try {
      const x0 = tensor(net.inCh, width, height, USAGE.COPY_DST);
      device.queue.writeBuffer(x0.buffer, 0, input as Float32Array<ArrayBuffer>, 0, net.inCh * width * height);
      const conv = (c: GpuConv, src: Tensor, opts: { gelu: boolean; stride?: number; pad?: number; cat?: Tensor }) => {
        const stride = opts.stride ?? 1;
        const pad = opts.pad ?? (c.k === 3 ? 1 : 0);
        const ow = Math.floor((src.width + 2 * pad - c.k) / stride) + 1;
        const oh = Math.floor((src.height + 2 * pad - c.k) / stride) + 1;
        const out = tensor(c.outCh, ow, oh, c === net.head ? USAGE.COPY_SRC : 0);
        this.conv(model.weights, model.nets, c, src, opts.cat ?? null, out, stride, pad, opts.gelu);
        return out;
      };

      const skips: Tensor[] = [];
      let cur = x0;
      for (let l = 0; l < net.depth; l++) {
        const tmp = conv(net.enc1[l]!, cur, { gelu: true });
        if (cur !== x0) free(cur);
        const skip = conv(net.enc2[l]!, tmp, { gelu: true });
        free(tmp);
        cur = conv(net.down[l]!, skip, { gelu: false, stride: 2, pad: 0 });
        skips.push(skip);
      }
      const tmp = conv(net.bot1, cur, { gelu: true });
      free(cur);
      let x = conv(net.bot2, tmp, { gelu: true });
      free(tmp);
      for (let i = 0; i < net.depth; i++) {
        const l = net.depth - 1 - i;
        // The 1×1 conv before the nearest upsample, as on the CPU.
        const v = conv(net.up[i]!, x, { gelu: false });
        free(x);
        const skip = skips[l]!;
        const d1 = conv(net.dec1[i]!, skip, { gelu: true, cat: v });
        free(v, skip);
        x = conv(net.dec2[i]!, d1, { gelu: true });
        free(d1);
      }
      const head = conv(net.head, x, { gelu: false });
      free(x, x0);

      const bytes = head.channels * width * height * 4;
      const readback = device.createBuffer({ size: bytes, usage: USAGE.MAP_READ | USAGE.COPY_DST });
      live.add(readback);
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(head.buffer, 0, readback, 0, bytes);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(MAP_READ_MODE);
      const values = new Float32Array(readback.getMappedRange().slice(0));
      readback.unmap();
      return values;
    } finally {
      for (const b of live) b.destroy();
    }
  }

  /** `out = conv(src ‖ cat)`, submitted in bands of rows. */
  private conv(
    weights: GPUBuffer,
    nets: GpuModel,
    c: GpuConv,
    src: Tensor,
    cat: Tensor | null,
    out: Tensor,
    stride: number,
    pad: number,
    gelu: boolean,
  ) {
    const { device } = this;
    const inChA = cat ? src.channels : c.inCh;
    if (inChA + (cat?.channels ?? 0) !== c.inCh) throw new Error('Channels and weights disagree');
    const macsPerRow = out.width * c.outCh * c.inCh * c.k * c.k;
    const tiled = c.k === 3 && stride === 1 && pad === 1;
    const pipeline = tiled ? this.pipeline3 : this.pipeline;
    const rows = Math.max(TILE, Math.floor(SUBMIT_MACS / macsPerRow / TILE) * TILE);
    for (let y0 = 0; y0 < out.height; y0 += rows) {
      const band = Math.min(rows, out.height - y0);
      const uniform = device.createBuffer({ size: CONV_BYTES, usage: USAGE.UNIFORM | USAGE.COPY_DST });
      const data = new ArrayBuffer(CONV_BYTES);
      const u = new Uint32Array(data);
      const f = new Float32Array(data);
      u.set([c.w, c.b, c.inCh, c.outCh, c.k, stride, pad, gelu ? 1 : 0]);
      u.set([src.width, src.height, out.width, out.height, inChA, y0], 8);
      f[14] = nets.frac1Sqrt2;
      f.set(nets.erfP, 16);
      f.set(nets.erfQ, 24);
      device.queue.writeBuffer(uniform, 0, data);
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: { buffer: weights } },
          { binding: 2, resource: { buffer: src.buffer } },
          { binding: 3, resource: { buffer: cat?.buffer ?? this.empty } },
          { binding: 4, resource: { buffer: out.buffer } },
        ],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      if (tiled)
        pass.dispatchWorkgroups(Math.ceil(out.width / (TILE * PX)), Math.ceil(band / TILE), Math.ceil(c.outCh / OC3));
      else
        pass.dispatchWorkgroups(
          Math.ceil(out.width / WORKGROUP),
          Math.ceil(band / WORKGROUP),
          Math.ceil(c.outCh / OC_BLOCK),
        );
      pass.end();
      device.queue.submit([encoder.finish()]);
      uniform.destroy();
    }
  }
}
