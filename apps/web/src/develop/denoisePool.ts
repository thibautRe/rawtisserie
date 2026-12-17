/**
 * Raw denoise tiles (roadmap 3.5) run on workers of their own (`denoise.worker.ts`),
 * started when a recipe needs them and ended when there's nothing left to do, so their
 * memory (a model, and several hundred MB of scratch per tile) goes with them. Not the
 * render pool's: a tile takes seconds, and colour drags would wait behind it. As many
 * as the cores and memory allow (`denoiseWorkers`): the pipeline worker hands out no
 * new tile during a drag, so the page keeps its share.
 *
 * With WebGPU, one more worker runs tiles' nets on the GPU (`@rawtisserie/pipeline/gpu-denoise`), one tile
 * at a time, dozens of times faster, and takes them all. Its results aren't the CPU's
 * bytes (GPUs fuse multiply-adds), a few values a level apart: they're used as they are,
 * kept and exported. If the GPU can't (no WebGPU, too little memory, a lost device),
 * `gpu` turns false and the CPU workers do it all.
 */
import type { DenoiseTile } from '@rawtisserie/pipeline/wasm';
import type { DenoiseRequest, DenoiseResponse } from './protocol.ts';
import { startWorker } from './startWorker.ts';

/** Never more than this. */
const MAX_WORKERS = 8;

/** Peak memory of one tile (`denoise::TILE` and its margins), by model size, in MB. */
const TILE_MB: Record<string, number> = { quarter: 450, half: 750, large: 1300 };

/**
 * How many tiles of `model` may run at once here: about 3/8 of the hardware threads,
 * within half of the device's memory (`navigator.deviceMemory`, Chrome's estimate,
 * capped at 8 GB; 8 GB assumed where it's not given). A whole 42 MP photo on an 8-core,
 * 16-thread laptop took 62 s with 4 workers, 49 s with 6 and 52 s with 8: past that,
 * they share cores and memory bandwidth.
 */
export function denoiseWorkers(model: string): number {
  const cores = Math.max(1, Math.round(((navigator.hardwareConcurrency || 2) * 3) / 8));
  const memoryGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const size = Object.keys(TILE_MB).find((s) => model.includes(`-${s}-`)) ?? 'large';
  const byMemory = Math.floor((memoryGb * 1024) / 2 / TILE_MB[size]!);
  return Math.max(1, Math.min(MAX_WORKERS, cores, byMemory));
}
class NoGpuError extends Error {}

/** Workers end this long after their last tile. */
const IDLE_MS = 20_000;

interface Slot {
  worker: Worker;
  model: string | null;
  busy: boolean;
}

export interface TileResult {
  key: bigint;
  core: Uint32Array;
  /** Null if it failed (the developer hands the tile out again). */
  values: Float32Array | null;
}

export class DenoisePool {
  private slots: Promise<Slot>[] = [];
  private gpuSlot: Promise<Slot> | null = null;
  /** Whether to try the GPU: false once it failed, and in browsers without WebGPU. */
  gpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  /** Whether the GPU has denoised a tile. */
  gpuWorks = false;
  private pending = new Map<number, { resolve: (v: ArrayBuffer) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** The most workers it starts (callers keep at most `denoiseWorkers(model)` tiles going). */
  readonly size = MAX_WORKERS;
  private wasm: Promise<WebAssembly.Module>;

  constructor(wasm: Promise<WebAssembly.Module>) {
    this.wasm = wasm;
  }

  /**
   * Denoises `tile` with `model` (its bytes, sent to a worker that doesn't have it), on a
   * free worker. Resolves with the result, or a failure (never rejects).
   */
  async run(tile: DenoiseTile, model: string, bytes: Uint8Array, onGpu = false): Promise<TileResult> {
    const core = new Uint32Array(tile.core);
    const key = tile.key;
    const msg = {
      type: 'run' as const,
      model,
      core: Array.from(core),
      size: tile.size,
      xtrans: tile.xtrans,
      noise: Array.from(tile.noise),
      planes: tile.takePlanes().buffer as ArrayBuffer,
      gpu: onGpu,
    };
    tile.free();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    let slot: Slot | null = null;
    try {
      slot = onGpu ? await this.takeGpu() : await this.take();
      if (slot.model !== model) {
        const copy = bytes.slice().buffer;
        slot.worker.postMessage({ type: 'model', model, bytes: copy } satisfies DenoiseRequest, [copy]);
        slot.model = model;
      }
      const values = await this.request(slot.worker, msg);
      if (onGpu) this.gpuWorks = true;
      return { key, core, values: new Float32Array(values) };
    } catch (err) {
      if (err instanceof NoGpuError) {
        console.info('Denoising on the CPU:', err.message);
        this.gpu = false;
        this.gpuWorks = false;
      } else console.warn('Denoising a tile failed', err);
      return { key, core, values: null };
    } finally {
      if (slot) slot.busy = false;
      this.scheduleIdle();
    }
  }

  dispose() {
    void this.end();
  }

  /** The GPU's worker (callers keep one tile going on it). */
  private async takeGpu(): Promise<Slot> {
    this.gpuSlot ??= this.start(true);
    const slot = await this.gpuSlot;
    slot.busy = true;
    return slot;
  }

  /** A free worker, started if there's room for one (callers keep at most `size` tiles going). */
  private async take(): Promise<Slot> {
    for (;;) {
      const slots = await Promise.all(this.slots);
      const free = slots.find((s) => !s.busy);
      if (free) {
        free.busy = true;
        return free;
      }
      if (this.slots.length < this.size) {
        const slot = this.start();
        this.slots.push(slot);
        const s = await slot;
        s.busy = true;
        return s;
      }
      // All busy: try again once one answers.
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private async start(gpu = false): Promise<Slot> {
    const module = await this.wasm;
    const worker = await startWorker(
      () => new Worker(new URL('./denoise.worker.ts', import.meta.url), { type: 'module' }),
      'denoise worker',
    );
    worker.onmessage = (e: MessageEvent<DenoiseResponse>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.type === 'error') p.reject(e.data.noGpu ? new NoGpuError(e.data.message) : new Error(e.data.message));
      else p.resolve(e.data.values);
    };
    worker.onerror = (e) => {
      const err = new Error(e.message || 'Denoise worker crashed');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      // Its memory may be what failed: start afresh next time, on the CPU if it was the GPU's.
      if (gpu) this.gpu = false;
      void this.end();
    };
    worker.postMessage({ type: 'init', module } satisfies DenoiseRequest);
    return { worker, model: null, busy: false };
  }

  private request(worker: Worker, msg: Omit<Extract<DenoiseRequest, { type: 'run' }>, 'id'>) {
    const id = this.nextId++;
    return new Promise<ArrayBuffer>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...msg, id } satisfies DenoiseRequest, [msg.planes]);
    });
  }

  private scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      void Promise.all(this.gpuSlot ? [...this.slots, this.gpuSlot] : this.slots).then((slots) => {
        if (slots.every((s) => !s.busy)) void this.end();
      });
    }, IDLE_MS);
  }

  private async end() {
    const all = this.gpuSlot ? [...this.slots, this.gpuSlot] : this.slots;
    const slots = await Promise.all(all.map((s) => s.catch(() => null)));
    this.slots = [];
    this.gpuSlot = null;
    for (const s of slots) s?.worker.terminate();
  }
}
