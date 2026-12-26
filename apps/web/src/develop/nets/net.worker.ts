/**
 * Neural nets in the browser (roadmap 4.23's runner): ONNX models run by onnxruntime-web
 * on WebGPU. Their results are kept (a photo's depth map, made once), never compared with
 * another engine's byte for byte, so a GPU a level off doesn't matter.
 *
 * A session is made once per model, from the file the page sends with the first run
 * (`nets.ts` fetches and caches it), on a device asking for the adapter's own limits:
 * WebGPU's defaults are lower than what some nets' kernels bind.
 */
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import type { NetRequest, NetResponse } from './protocol.ts';

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
// Without cross-origin isolation there are no wasm threads; the GPU does the work anyway.
ort.env.wasm.numThreads = 1;

/** The adapter's limits worth asking for (each defaults lower). */
const LIMITS = [
  'maxBufferSize',
  'maxStorageBufferBindingSize',
  'maxStorageBuffersPerShaderStage',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY',
  'maxComputeWorkgroupSizeZ',
] as const;

let device: Promise<void> | null = null;

function prepareDevice(): Promise<void> {
  device ??= (async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('No WebGPU adapter');
    const requiredLimits = Object.fromEntries(LIMITS.map((k) => [k, adapter.limits[k]]));
    const requiredFeatures: GPUFeatureName[] = adapter.features.has('shader-f16') ? ['shader-f16'] : [];
    ort.env.webgpu.device = await adapter.requestDevice({ requiredLimits, requiredFeatures });
  })();
  return device;
}

const sessions = new Map<string, Promise<ort.InferenceSession>>();

async function session(model: string, bytes: ArrayBuffer | undefined): Promise<ort.InferenceSession> {
  let s = sessions.get(model);
  if (!s) {
    if (!bytes) throw new Error(`No file for model ${model}`);
    s = prepareDevice().then(() =>
      ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      }),
    );
    s.catch(() => sessions.delete(model));
    sessions.set(model, s);
  }
  return s;
}

const post = (msg: NetResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<NetRequest>) => {
  const msg = e.data;
  try {
    const s = await session(msg.model, msg.bytes);
    const feeds = { [msg.input]: new ort.Tensor('float32', msg.data, msg.dims) };
    const out = await s.run(feeds, [msg.output]);
    const tensor = out[msg.output]!;
    const data = (await tensor.getData(true)) as Float32Array;
    post({ id: msg.id, ok: true, data, dims: [...tensor.dims] }, [data.buffer as ArrayBuffer]);
  } catch (err) {
    post({ id: msg.id, ok: false, message: err instanceof Error ? err.message : String(err) });
  }
};
