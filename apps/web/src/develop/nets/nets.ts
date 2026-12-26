/**
 * Neural nets in the browser (roadmap 4.23's runner): which this browser can run, and
 * running them on a worker (`net.worker.ts`), started on first use and stopped once idle
 * (its GPU memory with it). Models are the server's files (`/api/net-models/:id`), kept
 * in the browser once downloaded (`fetchModelFile`).
 *
 * WebGPU only: without it, the server estimates (a library photo), or there's nothing
 * (the public developer). On the CPU in a browser, wasm has no threads here (no
 * cross-origin isolation) and runs out of memory on the larger nets.
 */
import { fetchModelFile } from '../modelFiles.ts';
import type { NetRequest, NetResponse } from './protocol.ts';

/** A net's file on the server, which an id never names another of. */
export const netModelUrl = (model: string) => `/api/net-models/${encodeURIComponent(model)}`;

/** Most storage buffers a shader of the nets binds (BiRefNet's patches need a rewrite past 10). */
const STORAGE_BUFFERS = 8;

let supported: Promise<boolean> | null = null;

/** Whether this browser can run the nets (WebGPU, with the limits they need). */
export function netsSupported(): Promise<boolean> {
  supported ??= (async () => {
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter().catch(() => null);
    return !!adapter && adapter.limits.maxStorageBuffersPerShaderStage >= STORAGE_BUFFERS;
  })();
  return supported;
}

/** Stopped once idle this long: a session holds hundreds of MB of the GPU's memory. */
const IDLE_MS = 60_000;

let worker: Worker | null = null;
/** The models the running worker has a session for (or is making one). */
let loaded = new Set<string>();
const pending = new Map<number, { resolve: (r: NetResponse) => void }>();
let nextId = 1;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function start(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./net.worker.ts', import.meta.url), { type: 'module', name: 'nets' });
  w.onmessage = (e: MessageEvent<NetResponse>) => {
    pending.get(e.data.id)?.resolve(e.data);
    pending.delete(e.data.id);
    if (!pending.size) idle();
  };
  w.onerror = (e) => {
    e.preventDefault();
    stop(new Error(e.message || 'The net worker failed'));
  };
  worker = w;
  return w;
}

function stop(err?: Error) {
  worker?.terminate();
  worker = null;
  loaded = new Set();
  for (const p of pending.values()) p.resolve({ id: 0, ok: false, message: err?.message ?? 'Stopped' });
  pending.clear();
}

function idle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!pending.size) stop();
  }, IDLE_MS);
}

export interface NetRun {
  /** The model's id (`DEPTH_MODEL`…): its file is `netModelUrl(model)`. */
  model: string;
  input: string;
  data: Float32Array;
  dims: number[];
  output: string;
  /** How much of the model's file has come, while it downloads (the first time). */
  onProgress?: (fraction: number) => void;
}

/** One run of a net: its output. Fails without WebGPU, the model's file or the GPU's memory. */
export async function runNet(run: NetRun): Promise<{ data: Float32Array; dims: number[] }> {
  if (!(await netsSupported())) throw new Error('This browser can’t run the nets');
  let bytes: ArrayBuffer | undefined;
  if (!loaded.has(run.model)) {
    bytes = (await fetchModelFile(netModelUrl(run.model), 'net-models', run.onProgress)) ?? undefined;
    if (!bytes) throw new Error(`Model ${run.model} unavailable`);
  }
  if (idleTimer) clearTimeout(idleTimer);
  const w = start();
  const id = nextId++;
  const msg: NetRequest = {
    id,
    model: run.model,
    bytes,
    input: run.input,
    data: run.data,
    dims: run.dims,
    output: run.output,
  };
  const answer = new Promise<NetResponse>((resolve) => pending.set(id, { resolve }));
  w.postMessage(msg, bytes ? [bytes, run.data.buffer as ArrayBuffer] : [run.data.buffer as ArrayBuffer]);
  loaded.add(run.model);
  const r = await answer;
  if (!r.ok) {
    // The session may not have been made: sent again with the next run.
    loaded.delete(run.model);
    throw new Error(r.message);
  }
  return { data: r.data, dims: r.dims };
}
