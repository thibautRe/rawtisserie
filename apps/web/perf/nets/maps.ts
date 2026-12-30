/**
 * A map's net (depth, sky) through the app's runner (`src/develop/nets/`: the worker,
 * onnxruntime-web on WebGPU, the model downloaded from `/api/net-models/:id`) against
 * onnxruntime-web on the CPU (wasm, the kernels the server's onnxruntime runs), on a
 * photo's `mapInput` (or its centre); then both answers encoded as maps
 * (`Developer.encodeMap`) and compared level for level.
 */
import init, { Developer } from '@rawtisserie/pipeline/wasm';
import { MAP_MODELS, MAP_NETS, type MapKind } from '@rawtisserie/pipeline';
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { netModelUrl, netsSupported, runNet } from '../../src/develop/nets/nets.ts';

export interface MapOutcome {
  adapter: string;
  width: number;
  height: number;
  /** Largest difference of an answer, relative to the CPU's range. */
  relative: number;
  /** The maps' values (0 … 1023) apart, at most and on average. */
  maxLevels: number;
  meanLevels: number;
  gpuMs: number;
  cpuMs: number;
}

declare global {
  interface Window {
    mapNet: (kind: MapKind, rawUrl: string, crop: number) => Promise<MapOutcome>;
  }
}

/** A map's values, decoded as `PhotoMap::from_bytes` does. */
async function levels(map: Uint8Array): Promise<Uint16Array> {
  const view = new DataView(map.buffer, map.byteOffset, map.byteLength);
  const width = view.getUint32(8, true);
  const height = view.getUint32(12, true);
  const n = width * height;
  const inflated = new Response(new Blob([map.slice(16)]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
  const raw = new Uint8Array(await inflated.arrayBuffer());
  const values = new Uint16Array(n);
  for (let k = 0; k < n; k++) {
    const prev = k % width > 0 ? values[k - 1]! : k >= width ? values[k - width]! : 0;
    values[k] = (prev + (raw[k]! | (raw[n + k]! << 8))) & 0xffff;
  }
  return values;
}

/** The centre `side × side` of `(3, height, width)` planes (`side` a multiple of the net's 14). */
function centre(pixels: Float32Array, width: number, height: number, side: number): Float32Array {
  const [x0, y0] = [Math.floor((width - side) / 2), Math.floor((height - side) / 2)];
  const out = new Float32Array(3 * side * side);
  for (let c = 0; c < 3; c++)
    for (let y = 0; y < side; y++) {
      const from = c * width * height + (y0 + y) * width + x0;
      out.set(pixels.subarray(from, from + side), (c * side + y) * side);
    }
  return out;
}

/**
 * `crop`: a centre square of the input that side (0: the whole), for slow GPUs
 * (SwiftShader); a net of a fixed size (the sky's) is always run whole.
 */
window.mapNet = async (kind, rawUrl, crop) => {
  await init();
  if (!(await netsSupported())) throw new Error('No WebGPU');
  const adapter = await navigator.gpu.requestAdapter();
  const dev = new Developer(new Uint8Array(await (await fetch(rawUrl)).arrayBuffer()));
  const input = dev.mapInput(kind);
  const side = kind === 'depth' && crop && Math.min(crop, input.width, input.height);
  const [width, height] = side ? [side, side] : [input.width, input.height];
  const pixels = side ? centre(input.pixels, input.width, input.height, side) : input.pixels;
  input.free();
  const dims = [1, 3, height, width];

  let t = performance.now();
  const net = MAP_NETS[kind];
  const gpu = await runNet({
    model: MAP_MODELS[kind],
    input: net.input,
    data: pixels.slice(),
    dims,
    output: net.output,
  });
  const gpuMs = performance.now() - t;

  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = 1;
  const model = new Uint8Array(await (await fetch(netModelUrl(MAP_MODELS[kind]))).arrayBuffer());
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  t = performance.now();
  const out = await session.run({ [net.input]: new ort.Tensor('float32', pixels, dims) });
  const cpuMs = performance.now() - t;
  const cpu = out[net.output]!.data as Float32Array;
  await session.release();

  let lo = Infinity;
  let hi = -Infinity;
  let diff = 0;
  for (let i = 0; i < cpu.length; i++) {
    lo = Math.min(lo, cpu[i]!);
    hi = Math.max(hi, cpu[i]!);
    diff = Math.max(diff, Math.abs(cpu[i]! - gpu.data[i]!));
  }
  const [a, b] = await Promise.all([
    levels(dev.encodeMap(kind, gpu.data, width, height)),
    levels(dev.encodeMap(kind, cpu, width, height)),
  ]);
  dev.free();
  let maxLevels = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    maxLevels = Math.max(maxLevels, d);
    sum += d;
  }
  const info = adapter?.info;
  return {
    adapter: info ? `${info.vendor} ${info.architecture} ${info.description}`.trim() : 'unknown',
    width,
    height,
    relative: diff / (hi - lo),
    maxLevels,
    meanLevels: sum / a.length,
    gpuMs,
    cpuMs,
  };
};
