/// <reference lib="webworker" />
/**
 * One worker of the pipeline worker's denoise pool (`denoisePool.ts`): holds a raw
 * denoise model (`DenoiseRunner`) and denoises the tiles it's sent, one at a time, on
 * the CPU, or with its nets on the GPU (`gpu/denoise.ts`) for the pool's GPU worker.
 */
import init, { DenoiseRunner } from '@rawtisserie/pipeline/wasm';
import { GpuDenoiser, type GpuModel } from './gpu/denoise.ts';
import type { DenoiseRequest, DenoiseResponse } from './protocol.ts';
import { announceAlive } from './startWorker.ts';

declare const self: DedicatedWorkerGlobalScope;

let started: (instance: Promise<unknown>) => void;
const ready = new Promise<unknown>((resolve) => (started = resolve));
/** The model loaded, and its id. */
let runner: { id: string; runner: DenoiseRunner } | null = null;

const post = (msg: DenoiseResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

/** Made on the first GPU tile; null without WebGPU. */
let gpu: Promise<GpuDenoiser | null> | null = null;

class NoGpu extends Error {}

/** A tile's nets on the GPU, the rest here (`DenoiseRunner.start`). */
async function onGpu(r: { id: string; runner: DenoiseRunner }, msg: Extract<DenoiseRequest, { type: 'run' }>) {
  gpu ??= GpuDenoiser.create().catch((err: unknown) => {
    console.warn('No GPU denoising', err);
    return null;
  });
  const denoiser = await gpu;
  if (!denoiser?.usable) throw new NoGpu('WebGPU is unavailable');
  if (denoiser.modelId !== r.id) denoiser.load(r.id, JSON.parse(r.runner.gpu) as GpuModel, r.runner.weights);
  const steps = r.runner.start(
    new Uint32Array(msg.core),
    msg.size,
    msg.xtrans,
    new Float32Array(msg.noise),
    new Float32Array(msg.planes),
  );
  try {
    for (let next = steps.next(); next; next = steps.next()) {
      const [coarse, w, h] = next;
      let head: Float32Array;
      try {
        head = await denoiser.forward(coarse === 1, steps.input(), w!, h!);
      } catch (err) {
        // Out of memory, past the device's buffers, or lost: the CPU does it.
        throw new NoGpu(err instanceof Error ? err.message : String(err));
      }
      steps.give(head);
    }
  } catch (err) {
    steps.free();
    throw err;
  }
  return steps.finish();
}

self.onmessage = async (event: MessageEvent<DenoiseRequest>) => {
  const msg = event.data;
  if (msg.type === 'init') return started(init({ module_or_path: msg.module }));
  try {
    await ready;
    if (msg.type === 'model') {
      runner?.runner.free();
      runner = null;
      runner = { id: msg.model, runner: new DenoiseRunner(new Uint8Array(msg.bytes)) };
      return;
    }
    if (runner?.id !== msg.model) throw new Error(`Model ${msg.model} not loaded`);
    const out = msg.gpu
      ? await onGpu(runner, msg)
      : runner.runner.run(
          new Uint32Array(msg.core),
          msg.size,
          msg.xtrans,
          new Float32Array(msg.noise),
          new Float32Array(msg.planes),
        );
    post({ type: 'denoised', id: msg.id, values: out.buffer as ArrayBuffer }, [out.buffer as ArrayBuffer]);
  } catch (err) {
    if (msg.type === 'run')
      post({
        type: 'error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
        noGpu: err instanceof NoGpu,
      });
    else console.error(err);
  }
};

announceAlive();
