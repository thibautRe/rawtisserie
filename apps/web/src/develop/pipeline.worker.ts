/// <reference lib="webworker" />
/**
 * Runs the WebAssembly pixel pipeline off the main thread. Holds at most one
 * decoded RAW file; the pipeline caches its demosaiced base image between renders.
 * When only the point operations need to run (colour edits), they are split across
 * a pool of workers, at full size even while dragging.
 */
import {
  type EditParams,
  type FocusMap,
  type SensorMapping,
  activeDenoise,
  denoiseKeyName,
  denoiseModelId,
  exposurePhotos,
  lutIds,
  colorPositions,
  toSensor,
} from '@rawtisserie/pipeline';
import init, { type DetailJob, Developer, parseLut } from '@rawtisserie/pipeline/wasm';
import wasmUrl from '@rawtisserie/pipeline/wasm/pipeline_bg.wasm?url';
import { DenoisePool, type TileResult, denoiseWorkers } from './denoisePool.ts';
import { PointPool } from './pointPool.ts';
import { announceAlive } from './startWorker.ts';
import type {
  DenoiseEvent,
  DenoiseStatus,
  GuideLine,
  Overlays,
  PerspectiveCorrection,
  PixelSample,
  Placement,
  Region,
  WorkerRequest,
  WorkerResponse,
} from './protocol.ts';
import { computeScope, srgbSamples } from './scopes.ts';
import { type DisplaySpace, imageColorSpace } from './displaySpace.ts';
import { mark, startTimings, takeTimings } from './timings.ts';
import type { Engine } from './gpu/allowed.ts';
import { GpuPointPass } from './gpu/gpuPointPass.ts';
import { GpuDiffuser, type GpuDiffuseStep } from './gpu/diffuse.ts';
import { GpuEqualizer, type GpuEqualizerStep } from './gpu/equalizer.ts';
import { GpuGlow, type GpuGlowStep } from './gpu/glow.ts';
import { GpuGrain, type GpuGrainStep } from './gpu/grain.ts';

declare const self: DedicatedWorkerGlobalScope;

// Fetched and compiled once here: the pool's workers get the compiled module.
const wasm = WebAssembly.compileStreaming(fetch(wasmUrl));
const ready = wasm.then((module) => init({ module_or_path: module }));
let developer: Developer | null = null;
// Export workers (`LocalRenderBackend({ pool: false })`) render one photo each, several
// at once: they don't need a pool of their own.
const pool = self.name === 'export' ? null : PointPool.create(wasm);
/** The pool, once its workers are up (until then, this worker renders alone). */
const livePool = () => (pool?.ready ? pool : null);
/**
 * The point pass on the GPU (roadmap 2.8), tried before the pool: null without WebGL 2
 * (and in export workers, whose renders are final).
 */
const gpu = self.name === 'export' ? null : GpuPointPass.create();
const liveGpu = () => (gpu?.usable ? gpu : null);
/** How its colours were wrong, once it's off for that. */
const gpuFault = () => gpu?.fault ?? null;
/** Whether the page lets the GPU be used (`gpu/allowed.ts`), as of its last render or export. */
let gpuOn = true;

/** Follows the page's GPU switch. Switched off, what the GPU made in the caches goes too. */
function followGpuSwitch(dev: Developer, on: boolean) {
  if (on === gpuOn) return;
  gpuOn = on;
  if (!on) dev.releaseCache();
}
/**
 * The spatial stages on the GPU (WebGPU compute, roadmap 2.8), tried before the pool:
 * diffuse steps, and the contrast equalizer's and glows' (`equalizer`, `glow`: null if
 * their shaders don't compile). Null without WebGPU, once it failed, and in export
 * workers. Its outputs are within a level of the CPU's: used as they are, exports included.
 */
interface GpuStages {
  diffuser: GpuDiffuser;
  equalizer: GpuEqualizer | null;
  glow: GpuGlow | null;
  grain: GpuGrain | null;
}
let gpuStages: Promise<GpuStages | null> =
  self.name === 'export'
    ? Promise.resolve(null)
    : GpuDiffuser.create()
        .then(async (diffuser) => {
          if (!diffuser) return null;
          const [equalizer, glow, grain] = await Promise.all([
            GpuEqualizer.create(diffuser.device),
            GpuGlow.create(diffuser.device),
            GpuGrain.create(diffuser.device),
          ]);
          return { diffuser, equalizer, glow, grain };
        })
        .catch(() => null);

const post = (msg: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

/**
 * Whether WebAssembly trapped (out of memory, or a panic: `panic = "abort"`). Its instance
 * is then left broken, so the page is told once (`crashed`) and starts another worker.
 */
let crashed = false;
function trapped(err: unknown): boolean {
  if (!(err instanceof WebAssembly.RuntimeError)) return false;
  if (!crashed) {
    crashed = true;
    post({ type: 'crashed', id: 0, message: err.message });
  }
  return true;
}

/** For what catches errors to go on without: a trap goes on up (and is told). */
function rethrowTrap(err: unknown) {
  if (trapped(err)) throw err;
}

// Traps outside a message (sampling, denoising between messages).
self.addEventListener('error', (e) => trapped(e.error));
self.addEventListener('unhandledrejection', (e) => trapped(e.reason));

/**
 * RGBA8 pixels as an image the page can show without copying them on its thread,
 * tagged with the space they're encoded for (sRGB but for renders for a P3 screen).
 */
const toBitmap = (data: Uint8Array, width: number, height: number, space: DisplaySpace = 'srgb') =>
  createImageBitmap(
    new ImageData(new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.length), width, height, {
      colorSpace: imageColorSpace(space),
    }),
  );

/**
 * Before a render, have the GPU compute its uncached detail steps (`allowGpu`: diffuse,
 * contrast equalizer, glow, film grain), or else the pool the channels of its diffuse steps in
 * parallel (the developer would do them one after the other), and then (`allowGpu`) measure
 * its masks feathered whole: the render then uses them.
 */
async function offloadDetail(
  dev: Developer,
  params: string,
  maxWidth: number,
  maxHeight: number,
  region: Uint32Array | undefined,
  allowGpu: boolean,
) {
  await offloadSteps(dev, params, maxWidth, maxHeight, region, allowGpu);
  if (allowGpu) offloadMasks(dev, params, maxWidth, maxHeight, region);
}

/** Whether masks feathered whole are measured on the GPU: not after it failed once. */
let masksOnGpu = true;

/**
 * Masks feathered whole measured on the GPU (WebGL, `GpuPointPass.measureMask`): on the
 * CPU, their instance's input is the point modules before it over the whole render, on
 * this thread, whenever one of them changes. The developer feathers what comes back.
 */
function offloadMasks(
  dev: Developer,
  params: string,
  maxWidth: number,
  maxHeight: number,
  region: Uint32Array | undefined,
) {
  const pass = masksOnGpu ? liveGpu() : null;
  // Its masks are kept: none before it's known to render right (the first frame's check).
  if (!pass?.trusted) return;
  // Each job is one mask; a recipe rarely has more than a few.
  for (let i = 0; i < 16; i++) {
    const job = dev.nextMaskJob(params, maxWidth, maxHeight, region);
    mark('mask job');
    if (!job) return;
    try {
      const measured = pass.measureMask(dev, job);
      if (!measured) return;
      dev.provideMask(job.key, measured.values, measured.guide);
      mark('mask provide');
    } catch (err) {
      rethrowTrap(err);
      // Not again: the render measures them itself from now on.
      console.warn('Measuring a mask on the GPU failed', err);
      masksOnGpu = false;
      return;
    } finally {
      job.free();
    }
  }
}

async function offloadSteps(
  dev: Developer,
  params: string,
  maxWidth: number,
  maxHeight: number,
  region: Uint32Array | undefined,
  allowGpu: boolean,
) {
  const stages = allowGpu ? await gpuStages : null;
  const pool = livePool();
  if (!stages && !pool) return;
  // Each job is one step; a recipe rarely has more than a few.
  for (let i = 0; i < 16; i++) {
    const usable = stages?.diffuser.usable ? stages : null;
    const job = dev.nextDetailJob(
      params,
      maxWidth,
      maxHeight,
      region,
      !!(usable?.equalizer && usable.glow && usable.grain),
    );
    mark('detail job');
    if (!job) return;
    try {
      if (job.kind === 'equalizer' || job.kind === 'glow' || job.kind === 'grain') {
        try {
          if (!(await runOnGpu(dev, usable!, job))) return;
          continue;
        } catch (err) {
          rethrowTrap(err);
          // Not again: the developer computes them from now on, the pool diffuse steps.
          console.warn('A detail step on the GPU failed', err);
          gpuStages = Promise.resolve(null);
          return;
        }
      }
      const diffuse = job.takeDiffuse()!;
      try {
        const diffuser = usable?.diffuser;
        if (diffuser?.fits(diffuse.width * diffuse.height)) {
          const step = JSON.parse(diffuse.gpu) as GpuDiffuseStep;
          const planes = [0, 1, 2].map((c) => diffuse.takePlane(c));
          mark('detail take');
          try {
            const [red, green, blue] = await diffuser.run(step, diffuse.width, diffuse.height, planes, diffuse.mask);
            mark('detail gpu');
            dev.provideDiffuse(diffuse.key, diffuse.width, diffuse.height, red!, green!, blue!);
            mark('detail provide');
            continue;
          } catch (err) {
            rethrowTrap(err);
            // Not again: the pool (or the developer) takes diffuse steps from now on.
            console.warn('Diffusing on the GPU failed', err);
            gpuStages = Promise.resolve(null);
            return;
          }
        }
        if (!pool) return;
        const [red, green, blue] = await pool.diffuse(diffuse);
        dev.provideDiffuse(diffuse.key, diffuse.width, diffuse.height, red, green, blue);
      } finally {
        diffuse.free();
      }
    } catch (err) {
      rethrowTrap(err);
      // The render computes what's missing itself.
      console.warn('Diffusing on the pool failed', err);
      return;
    } finally {
      job.free();
    }
  }
}

/** An equalizer's, a glow's or film grain's job run on the GPU and handed back; false if it doesn't fit. */
async function runOnGpu(dev: Developer, stages: GpuStages, job: DetailJob): Promise<boolean> {
  if (job.kind === 'equalizer') {
    const equalizer = stages.equalizer!;
    if (!equalizer.fits(job.width * job.height)) return false;
    const step = JSON.parse(job.gpu) as GpuEqualizerStep;
    const input = job.takeValues();
    mark('detail take');
    const values = await equalizer.run(step, job.width, job.height, input);
    mark('detail gpu');
    dev.provideEqualizer(job.key, job.width, job.height, values);
    mark('detail provide');
    return true;
  }
  if (job.kind === 'grain') {
    const grain = stages.grain!;
    const step = JSON.parse(job.gpu) as GpuGrainStep;
    if (!grain.fits(step.width * step.height)) return false;
    const tiles = job.takeTiles();
    const input = job.takeValues();
    mark('detail take');
    const values = await grain.run(step, tiles, input);
    mark('detail gpu');
    dev.provideGrain(job.key, step.width, step.height, values);
    mark('detail provide');
    return true;
  }
  const glow = stages.glow!;
  const step = JSON.parse(job.gpu) as GpuGlowStep;
  if (!glow.fits(step.width * step.height)) return false;
  const bright = job.takeBright();
  const input = job.takeValues();
  mark('detail take');
  const patch = await glow.run(step, bright, input);
  mark('detail gpu');
  dev.provideGlow(job.key, Uint32Array.from(step.patch), patch);
  mark('detail provide');
  return true;
}

/** A region as the wasm module takes it. */
const regionArg = (r: Region | null) => (r ? new Uint32Array([r.x, r.y, r.width, r.height]) : undefined);

/** The LUTs the page sent, packed, by id. */
const lutBytes = new Map<string, Uint8Array>();
/**
 * The LUTs loaded into the developer and the pool, least recently used first. A
 * 144³ table takes 9 MB in each of them, so those that recent recipes don't use go
 * (hovering the LUT menu goes through many).
 */
let loadedLuts: string[] = [];
/** How many LUTs that the recipe doesn't use stay loaded. */
const SPARE_LUTS = 2;

/** Load the LUTs `params` uses (those the page sent), and unload the oldest others. */
function prepareLuts(dev: Developer, params: EditParams) {
  const needed = lutIds(params).filter((id) => lutBytes.has(id));
  for (const id of needed) {
    if (!loadedLuts.includes(id)) {
      dev.loadLut(lutBytes.get(id)!);
      pool?.loadLut(id, lutBytes.get(id)!);
    }
    loadedLuts = [...loadedLuts.filter((x) => x !== id), id];
  }
  while (loadedLuts.length > needed.length + SPARE_LUTS) {
    const id = loadedLuts.find((x) => !needed.includes(x))!;
    dev.unloadLut(id);
    pool?.unloadLut(id);
    loadedLuts = loadedLuts.filter((x) => x !== id);
  }
}

/** The other photos' files the page sent (multiple exposure), by SHA-256. */
const exposureBytes = new Map<string, Uint8Array>();
/** The other photos decoded in the developer, least recently used first. */
let loadedExposures: string[] = [];

/**
 * Decode the other photos `params` blends in (those the page sent), and drop the others
 * but the last one (a decoded photo is as large as the RAW file's samples).
 */
function prepareExposures(dev: Developer, params: EditParams) {
  const needed = exposurePhotos(params).filter((sha) => exposureBytes.has(sha));
  for (const sha of needed) {
    if (!dev.hasExposure(sha)) {
      try {
        dev.loadExposure(sha, exposureBytes.get(sha)!);
      } catch (err) {
        rethrowTrap(err);
        // Not a photo the pipeline reads: rendered without it.
        console.warn('Decoding a multiple exposure’s photo failed', err);
        exposureBytes.delete(sha);
        continue;
      }
    }
    loadedExposures = [...loadedExposures.filter((x) => x !== sha), sha];
  }
  while (loadedExposures.length > needed.length + 1) {
    const sha = loadedExposures.find((x) => !needed.includes(x))!;
    dev.unloadExposure(sha);
    loadedExposures = loadedExposures.filter((x) => x !== sha);
  }
}

/** The LUTs loaded for thumbnails only, least recently used first (the LUT menu's go through all). */
let thumbnailLuts: string[] = [];

/**
 * Load the LUTs a thumbnail of `params` uses that the developer doesn't have, for
 * thumbnails only: they don't go to the pool, and few stay.
 */
function prepareThumbnailLuts(dev: Developer, params: EditParams) {
  const needed = lutIds(params).filter((id) => lutBytes.has(id) && !dev.hasLut(id));
  for (const id of needed) {
    if (!thumbnailLuts.includes(id)) dev.loadThumbnailLut(lutBytes.get(id)!);
    thumbnailLuts = [...thumbnailLuts.filter((x) => x !== id), id];
  }
  while (thumbnailLuts.length > needed.length + SPARE_LUTS) {
    const id = thumbnailLuts.find((x) => !needed.includes(x))!;
    dev.unloadThumbnailLut(id);
    thumbnailLuts = thumbnailLuts.filter((x) => x !== id);
  }
}

/** Where the photo loaded is in focus, once asked (it doesn't depend on the recipe). */
let focusMap: FocusMap | null = null;

/** The last sensor mapping, by the lens and geometry instances it comes from. */
let mapping: { key: string; value: SensorMapping } | null = null;
function sensorMapping(dev: Developer, params: EditParams, json: string): SensorMapping {
  const key = JSON.stringify(params.modules.filter((m) => m.kind === 'lens' || m.kind === 'geometry'));
  if (mapping?.key !== key) mapping = { key, value: JSON.parse(dev.sensorMapping(json)) as SensorMapping };
  return mapping.value;
}

// ── Raw denoise (roadmap 3.5) ──────────────────────────────────────────────────
// Tiles are denoised beside renders, on workers of their own (an export worker, which
// has none, denoises in place before exporting). Results are taken in between
// messages only, so a render never sees its photo change halfway.

const denoisePool = self.name === 'export' ? null : new DenoisePool(wasm);
const denoise = {
  /** The latest recipe rendered or exported, and its JSON. */
  params: null as EditParams | null,
  json: null as string | null,
  /** Where the view is on the sensor (normalised): those tiles first. */
  focus: [0.5, 0.5] as [number, number],
  /** Models the page sent, by id: for the developer and the pool. */
  models: new Map<string, Uint8Array>(),
  /** Models it couldn't send. */
  unavailable: new Set<string>(),
  asked: new Set<string>(),
  /**
   * Kept raw denoise (roadmap 3.12): keys already asked of the page (`needKept`), and
   * the asks it hasn't answered yet, by key: no tile or model for them meanwhile.
   */
  keptAsked: new Set<string>(),
  keptWaiting: new Map<string, number>(),
  nextAsk: 1,
  /** Bumped by every photo loaded: results for an earlier one are dropped. */
  generation: 0,
  inFlight: 0,
  /** Tiles on the GPU (one at a time). */
  gpuInFlight: 0,
  results: [] as (TileResult & { generation: number })[],
  /** The last status told, as JSON. */
  told: '',
  /** The key of the last denoised photo handed to the page to keep. */
  kept: null as string | null,
  timer: null as ReturnType<typeof setTimeout> | null,
  /** No new tile before then (`performance.now()`): a slider is being dragged. */
  pausedUntil: 0,
};

/** How long after a draft render (a drag) tiles wait, so the drag keeps the cores. */
const DRAG_PAUSE_MS = 400;

const tell = (event: DenoiseEvent, transfer: Transferable[] = []) => post({ type: 'denoise', id: 0, event }, transfer);

function resetDenoise() {
  denoise.generation++;
  denoise.results = [];
  denoise.asked.clear();
  denoise.keptAsked.clear();
  denoise.keptWaiting.clear();
  denoise.told = '';
  denoise.kept = null;
}

/** Follow `params`' raw denoise (after a render or for an export). */
function watchDenoise(params: EditParams, json: string, focus?: [number, number]) {
  denoise.params = params;
  denoise.json = json;
  if (focus) denoise.focus = focus;
  scheduleDenoise(150);
}

function scheduleDenoise(delay: number) {
  if (denoise.timer) clearTimeout(denoise.timer);
  denoise.timer = setTimeout(() => {
    denoise.timer = null;
    // Mid-message: `run` pumps once it's done.
    if (!running) pumpDenoise();
  }, delay);
}

/** Take results in, hand tiles out, and tell the page what changed. Between messages only. */
function pumpDenoise(): DenoiseStatus | null {
  if (crashed) return null;
  const dev = developer;
  const { json, params } = denoise;
  if (!dev || !json || !params) return null;
  for (const r of denoise.results.splice(0)) {
    if (r.generation === denoise.generation) dev.provideDenoiseTile(r.key, r.core, r.values ?? undefined);
  }
  let status = JSON.parse(dev.denoiseStatus(json)) as DenoiseStatus;
  // Not ready: the page may have it kept (roadmap 3.12). Asked first, once per key;
  // nothing is denoised or downloaded for it until it answers.
  const keyName = denoiseKeyName(params);
  if (keyName && (status.state === 'needsModel' || status.state === 'pending') && !denoise.keptAsked.has(keyName)) {
    const ask = denoise.nextAsk++;
    denoise.keptAsked.add(keyName);
    denoise.keptWaiting.set(keyName, ask);
    tell({ kind: 'needKept', key: keyName, ask });
  }
  const waiting = !!keyName && denoise.keptWaiting.has(keyName);
  if (waiting) status = { state: 'pending', looking: true, profileMatched: status.profileMatched };
  else if (status.state === 'needsModel' && status.model) {
    const bytes = denoise.models.get(status.model);
    if (bytes) {
      dev.loadDenoiseModel(status.model, bytes);
      status = JSON.parse(dev.denoiseStatus(json)) as DenoiseStatus;
    } else if (denoise.unavailable.has(status.model)) {
      status = { ...status, error: 'The denoising model could not be downloaded.' };
    } else if (!denoise.asked.has(status.model)) {
      denoise.asked.add(status.model);
      tell({ kind: 'needModel', model: status.model });
    }
  }
  const paused = denoise.pausedUntil - performance.now();
  const onGpu = gpuOn && !!denoisePool?.gpu;
  if (status.state === 'pending' && denoisePool && (denoisePool.gpuWorks || !onGpu))
    status = { ...status, device: onGpu ? 'gpu' : 'cpu' };
  const work = status.state === 'pending' && !waiting;
  if (work && denoisePool && paused > 0) scheduleDenoise(paused);
  else if (work && denoisePool) {
    const pool = denoisePool;
    /** Hands out the next tile, false when there's none. */
    const handOut = (gpu: boolean) => {
      const tile = dev.nextDenoiseTile(json, denoise.focus[0], denoise.focus[1]);
      if (!tile) return false;
      const bytes = denoise.models.get(tile.model);
      if (!bytes) {
        tile.free();
        return false;
      }
      const generation = denoise.generation;
      if (gpu) denoise.gpuInFlight++;
      else denoise.inFlight++;
      void pool.run(tile, tile.model, bytes, gpu).then((r) => {
        if (gpu) denoise.gpuInFlight--;
        else denoise.inFlight--;
        denoise.results.push({ ...r, generation });
        scheduleDenoise(0);
      });
      return true;
    };
    // The GPU takes them all, one at a time; the CPU's workers without it.
    if (onGpu) while (denoise.gpuInFlight < 1 && handOut(true));
    else {
      const active = activeDenoise(params);
      const limit = active ? denoiseWorkers(denoiseModelId(active.params.model)) : 1;
      while (denoise.inFlight < limit && handOut(false));
    }
  }
  if (keyName) status = { ...status, key: keyName };
  const told = JSON.stringify(status);
  if (told !== denoise.told) {
    denoise.told = told;
    tell({ kind: 'status', status });
  }
  // Denoised here (not taken in from a kept file): the page keeps it.
  if (status.state === 'ready' && keyName && keyName !== denoise.kept) {
    denoise.kept = keyName;
    const file = dev.keptDenoise(json);
    if (file) tell({ kind: 'denoised', key: keyName, file: file.buffer as ArrayBuffer }, [file.buffer as ArrayBuffer]);
  }
  return status;
}

/** Before an export: the recipe's raw denoise done, or an error. */
async function finishDenoise(dev: Developer, params: EditParams, json: string) {
  watchDenoise(params, json);
  for (;;) {
    const status = pumpDenoise();
    if (!status || status.state === 'off' || status.state === 'unsupported' || status.state === 'ready') return;
    if (status.error) throw new Error(status.error);
    if (status.state === 'pending' && !denoisePool) {
      dev.denoiseNow(json);
      continue;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

// ── Colour picker (roadmap 2.7) ───────────────────────────────────────────────
// The page says where the pointer is; the pixel there is read between messages (from
// the spatial stages' cache: it never renders), and again after each render.

/** A render the picker reads: its recipe, and the sizes whose spatial output may be cached (full size, then the draft). */
interface Sampled {
  json: string;
  sizes: [number, number, Region | null][];
}
const picker = {
  at: null as [number, number] | null,
  /** Whether the page shows a zoomed-in region (over the whole render). */
  zoomed: false,
  pins: [] as [number, number][],
  /** The last whole render, and the last region render (zoomed in): tried first. */
  fit: null as Sampled | null,
  region: null as Sampled | null,
  /** The last sample posted, as JSON. */
  told: 'null',
  timer: null as ReturnType<typeof setTimeout> | null,
};

function scheduleSample() {
  if (picker.timer) return;
  picker.timer = setTimeout(() => {
    picker.timer = null;
    // Mid-message: `run` samples once it's done.
    if (!running) pumpSample(true);
  }, 0);
}

/** `warm`: nothing else to do (see `sampleAt`). */
function pumpSample(warm: boolean) {
  if (crashed) return;
  const dev = developer;
  const read = (at: [number, number] | null) => {
    const json = at && dev ? sampleAt(dev, at, warm) : null;
    // With the place: a marker follows the pointer over flat areas too.
    return { at, json, key: json ? `${json}@${at!.join(',')}` : 'null' };
  };
  const hover = read(picker.at);
  const pins = picker.pins.map(read);
  const told = [hover, ...pins].map((s) => s.key).join('|');
  if (told === picker.told) return;
  picker.told = told;
  const parse = ({ at, json }: { at: [number, number] | null; json: string | null }) =>
    json && at ? { ...(JSON.parse(json) as Omit<PixelSample, 'at'>), at } : null;
  post({ type: 'sample', id: 0, sample: parse(hover), pins: pins.map(parse) });
}

/**
 * The pixel at `at` (normalised) of what's on screen, as JSON: zoomed in, the last region
 * render (if `at` is in it), else the last whole one. With `warm` (nothing else to do),
 * the whole render's spatial stages run again if their cache went (raw denoise's swap,
 * another size since), rather than give nothing.
 */
function sampleAt(dev: Developer, at: [number, number], warm: boolean): string | null {
  const { fit, region: zoomed } = picker;
  for (const r of [picker.zoomed ? zoomed : null, fit]) {
    for (const [w, h, region] of r?.sizes ?? []) {
      const json = sampleOne(dev, r!.json, w, h, region, at, false);
      if (json) return json;
    }
  }
  if (!warm || !fit) return null;
  const [w, h, region] = fit.sizes[0]!;
  return sampleOne(dev, fit.json, w, h, region, at, true);
}

function sampleOne(
  dev: Developer,
  json: string,
  w: number,
  h: number,
  region: Region | null,
  at: [number, number],
  warm: boolean,
) {
  const [fw, fh] = dev.outputSize(json, w, h);
  const x = Math.min(fw! - 1, Math.max(0, Math.floor(at[0] * fw!)));
  const y = Math.min(fh! - 1, Math.max(0, Math.floor(at[1] * fh!)));
  return dev.sample(json, w, h, regionArg(region), x, y, warm) ?? null;
}

/**
 * Where to read a pick (`pick` message): the size and region of what's shown, as the
 * picker samples it (the zoomed-in region when the area is on it, else the whole render,
 * at full size), and the area in pixels of that frame (at least one).
 */
function pickPlace(
  dev: Developer,
  json: string,
  msg: Extract<WorkerRequest, { type: 'pick' }>,
): [number, number, Region | null, Uint32Array] {
  const [l, t, r, b] = msg.area;
  const place = (w: number, h: number, region: Region | null) => {
    const [fw, fh] = dev.outputSize(json, w, h);
    const x0 = Math.min(fw! - 1, Math.max(0, Math.floor(l * fw!)));
    const y0 = Math.min(fh! - 1, Math.max(0, Math.floor(t * fh!)));
    const x1 = Math.min(fw!, Math.max(x0 + 1, Math.ceil(r * fw!)));
    const y1 = Math.min(fh!, Math.max(y0 + 1, Math.ceil(b * fh!)));
    const area = new Uint32Array([x0, y0, x1 - x0, y1 - y0]);
    const on =
      !region || (x0 < region.x + region.width && x1 > region.x && y0 < region.y + region.height && y1 > region.y);
    return on ? ([w, h, region, area] as [number, number, Region | null, Uint32Array]) : null;
  };
  for (const shown of [picker.zoomed ? picker.region : null, picker.fit]) {
    const [w, h, region] = shown?.sizes[0] ?? [];
    const at = w !== undefined && h !== undefined ? place(w, h, region ?? null) : null;
    if (at) return at;
  }
  return place(msg.maxWidth, msg.maxHeight, null)!;
}

// One message at a time: pool renders await their workers, and nothing else may touch
// the developer meanwhile. Thumbnails (menu previews) wait until nothing else does, so
// that a menu's worth of them doesn't hold up the render of the highlighted item.
const urgent: WorkerRequest[] = [];
const idle: WorkerRequest[] = [];
let running = false;
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  // Answers to what the worker asked for, which a message in progress (an export) may
  // be waiting on: taken in at once.
  if (msg.type === 'denoiseModel' || msg.type === 'keptDenoise') return void receive(msg);
  if (msg.type === 'pointer' || msg.type === 'pins') {
    if (msg.type === 'pointer') [picker.at, picker.zoomed] = [msg.at, msg.zoomed];
    else picker.pins = msg.pins;
    return scheduleSample();
  }
  (msg.type === 'thumbnail' ? idle : urgent).push(msg);
  void run();
};

async function receive(msg: Extract<WorkerRequest, { type: 'denoiseModel' | 'keptDenoise' }>) {
  try {
    await ready;
    if (msg.type === 'denoiseModel') {
      if (msg.bytes) denoise.models.set(msg.model, new Uint8Array(msg.bytes));
      else denoise.unavailable.add(msg.model);
    } else {
      // Only the ask still waiting: an answer for another photo (since loaded) is dropped.
      const key = [...denoise.keptWaiting].find(([, ask]) => ask === msg.ask)?.[0];
      if (key) {
        denoise.keptWaiting.delete(key);
        if (msg.bytes && developer) {
          try {
            developer.provideKeptDenoise(new Uint8Array(msg.bytes));
            // Not handed back to keep: it came from there.
            denoise.kept = key;
          } catch (err) {
            rethrowTrap(err);
            // Damaged, or another photo's: denoised here instead.
            console.warn('A kept raw denoise was refused', err);
          }
        }
      }
    }
    post({ type: 'done', id: msg.id });
  } catch (err) {
    trapped(err);
    post({ type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) });
  }
  scheduleDenoise(0);
}

async function run() {
  if (running) return;
  running = true;
  try {
    for (let msg = urgent.shift() ?? idle.shift(); msg; msg = urgent.shift() ?? idle.shift()) {
      await handle(msg);
      // Between messages too: a run of renders (a drag, a zoomed view coming in) would
      // keep the picker waiting otherwise.
      if (urgent.length || idle.length) pumpSample(false);
    }
  } finally {
    running = false;
  }
  pumpSample(true);
  pumpDenoise();
}

async function handle(msg: WorkerRequest) {
  if (msg.type === 'denoiseModel' || msg.type === 'keptDenoise') return receive(msg);
  if (msg.type === 'pointer' || msg.type === 'pins') return;
  const started = performance.now();
  if (msg.type === 'render') startTimings(started);
  try {
    if (crashed) throw new Error('The pipeline crashed');
    await ready;
    mark('wait');
    // Browser checks crash the pipeline on purpose (`crashNext`, set from Playwright).
    const scope = self as unknown as { crashNext?: boolean };
    if (scope.crashNext && msg.type !== 'load') {
      scope.crashNext = false;
      throw new WebAssembly.RuntimeError('unreachable (crashNext)');
    }
    if (msg.type === 'lut') {
      lutBytes.set(msg.lutId, new Uint8Array(msg.bytes));
      post({ type: 'lutLoaded', id: msg.id });
      return;
    }
    if (msg.type === 'map') {
      try {
        developer?.loadMap(new Uint8Array(msg.bytes));
      } catch (err) {
        rethrowTrap(err);
        // Damaged: its parts select everything, as without one.
        console.warn('A photo map was refused', err);
      }
      post({ type: 'done', id: msg.id });
      return;
    }
    if (msg.type === 'exposure') {
      exposureBytes.set(msg.sha256, new Uint8Array(msg.bytes));
      // Sent again (its high-res file after its fast copy, roadmap 10.4): decoded again.
      if (developer?.hasExposure(msg.sha256)) developer.unloadExposure(msg.sha256);
      post({ type: 'done', id: msg.id });
      return;
    }
    if (msg.type === 'parseLut') {
      const parsed = parseLut(new Uint8Array(msg.bytes));
      const packed = parsed.takePacked().buffer as ArrayBuffer;
      const { id: lutId, size, bitDepth } = parsed;
      parsed.free();
      post({ type: 'parsedLut', id: msg.id, lutId, size, bitDepth, packed }, [packed]);
      return;
    }
    if (msg.type === 'load') {
      developer?.free();
      developer = null;
      resetDenoise();
      // The new developer has none: the pool's go too, and come back as recipes use them.
      for (const id of loadedLuts) pool?.unloadLut(id);
      loadedLuts = [];
      thumbnailLuts = [];
      loadedExposures = [];
      const bytes = new Uint8Array(msg.bytes);
      developer = new Developer(bytes);
      // Dragging a later detail step's slider starts from the earlier steps' outputs.
      developer.keepDetailSteps(self.name !== 'export');
      // Its models are loaded again as recipes ask for them (from `denoise.models`).
      mapping = null;
      focusMap = null;
      picker.fit = picker.region = null;
      pool?.invalidate();
      gpu?.invalidate();
      post({
        type: 'loaded',
        id: msg.id,
        metadata: JSON.parse(developer.metadata()),
        fastBlock: developer.fastBlock,
        ms: performance.now() - started,
      });
      return;
    }
    if (!developer) throw new Error('No RAW file loaded');
    if (msg.type === 'focusMap') {
      focusMap ??= JSON.parse(developer.focusMap()) as FocusMap;
      post({ type: 'focusMap', id: msg.id, map: focusMap, ms: performance.now() - started });
      return;
    }
    if (msg.type === 'mapInput') {
      const input = developer.mapInput(msg.map);
      const { width, height, pixels } = input;
      input.free();
      post({ type: 'mapInput', id: msg.id, width, height, pixels, ms: performance.now() - started }, [pixels.buffer]);
      return;
    }
    if (msg.type === 'encodeMap') {
      const map = developer.encodeMap(msg.map, msg.values, msg.width, msg.height);
      const bytes = map.buffer.slice(map.byteOffset, map.byteOffset + map.byteLength) as ArrayBuffer;
      post({ type: 'encodedMap', id: msg.id, bytes, ms: performance.now() - started }, [bytes]);
      return;
    }
    // What the overlays are painted from needs its LUTs and photos too (a compared render's).
    const needs =
      msg.type === 'render' && msg.overlays.recipe
        ? { ...msg.params, modules: [...msg.params.modules, ...msg.overlays.recipe.modules] }
        : msg.params;
    if (msg.type === 'thumbnail') prepareThumbnailLuts(developer, msg.params);
    else if (msg.type !== 'fitPerspective') prepareLuts(developer, needs);
    if (msg.type !== 'fitPerspective') prepareExposures(developer, needs);
    const params = JSON.stringify(msg.params);
    if (msg.type === 'render' || msg.type === 'export') followGpuSwitch(developer, msg.gpu);
    if (msg.type === 'render') {
      developer.setDisplay(msg.display);
      const isDraft = msg.fullWidth !== msg.maxWidth || msg.fullHeight !== msg.maxHeight;
      const full = { width: msg.fullWidth, height: msg.fullHeight, region: regionArg(msg.fullRegion) };
      // Where the full-size render sits, which a draft stands in for.
      const [frameWidth, frameHeight] = developer.outputSize(params, full.width, full.height);
      const [x, y, fullWidth, fullHeight] = developer.outputRegion(params, full.width, full.height, full.region);
      const placement: Placement = {
        x: x!,
        y: y!,
        width: fullWidth!,
        height: fullHeight!,
        frameWidth: frameWidth!,
        frameHeight: frameHeight!,
      };
      const [sourceWidth, sourceHeight] = developer.outputSize(params, 0, 0);
      const sensor = sensorMapping(developer, msg.params, params);
      const focus = toSensor(sensor, (x! + fullWidth! / 2) / frameWidth!, (y! + fullHeight! / 2) / frameHeight!);
      if (isDraft) denoise.pausedUntil = performance.now() + DRAG_PAUSE_MS;
      mark('setup');
      // The mask and tone overlays of another recipe (a compared render shows the edited
      // image's): painted from it, before the clipping indicators painted from this one.
      const { recipe, ...own } = msg.overlays;
      const fromRecipe =
        recipe && (own.mask || own.toneCurve || own.toneRange)
          ? { mask: own.mask, maskView: own.maskView, toneCurve: own.toneCurve, toneRange: own.toneRange }
          : null;
      const ownOverlays: Overlays = fromRecipe ? { ...own, mask: null, toneCurve: null, toneRange: null } : own;
      const recipeJson = fromRecipe && JSON.stringify(recipe);
      const paintFromRecipe = (
        data: Uint8Array,
        width: number,
        height: number,
        maxWidth: number,
        maxHeight: number,
        region: Uint32Array | undefined,
      ) => {
        if (!fromRecipe) return;
        const json = JSON.stringify(fromRecipe);
        developer!.paintOverlays(recipeJson!, maxWidth, maxHeight, data, width, height, json, region);
      };
      if (!msg.compare) {
        picker[msg.fullRegion ? 'region' : 'fit'] = {
          json: params,
          sizes: [
            [full.width, full.height, msg.fullRegion],
            [msg.maxWidth, msg.maxHeight, msg.region],
          ],
        };
        watchDenoise(msg.params, params, [focus[0], focus[1]]);
      }
      // The scope shows the image, without the clipping indicators: drawn before them.
      const drawScope = (data: Uint8Array, width: number, height: number) => {
        const req = msg.scope;
        if (!req || req.width < 1 || req.height < 1) return null;
        // In sRGB, as the picker's values.
        const srgb = msg.display === 'srgb' ? { data, width, height } : srgbSamples(data, width, height);
        const pixels = computeScope(srgb.data, srgb.width, srgb.height, req);
        return { mode: req.mode, image: createImageBitmap(new ImageData(pixels, req.width, req.height)) };
      };
      const rendered = async (
        image: Uint8Array | ImageBitmap,
        width: number,
        height: number,
        scope: ReturnType<typeof drawScope>,
        engine: Engine,
      ) => {
        const bitmap =
          image instanceof ImageBitmap
            ? image
            : await toBitmap(image, width, height, msg.untagged ? 'srgb' : msg.display);
        const scopeBitmap = scope && (await scope.image);
        mark('bitmaps');
        post(
          {
            type: 'rendered',
            id: msg.id,
            width,
            height,
            fullWidth: fullWidth!,
            fullHeight: fullHeight!,
            placement,
            sourceWidth: sourceWidth!,
            sourceHeight: sourceHeight!,
            mapping: sensor,
            bitmap,
            scope: scope && { mode: scope.mode, bitmap: scopeBitmap! },
            engine,
            ms: performance.now() - started,
            timings: takeTimings(),
            gpuFault: gpuFault(),
          },
          scopeBitmap ? [bitmap, scopeBitmap] : [bitmap],
        );
      };
      // A draft stands in for a full-size render while dragging. If only the point
      // operations need to run, the GPU or the pool render full size about as fast: do
      // that (the GPU when it can run the recipe's point operations).
      const pool = livePool();
      const gpu = msg.gpu ? liveGpu() : null;
      // The overlays of a full-size render: stripe widths were scaled for the draft.
      let fullOverlays: Overlays = ownOverlays;
      if (isDraft && fullOverlays.stripes) {
        const [draftWidth] = developer.outputSize(params, msg.maxWidth, msg.maxHeight);
        fullOverlays = { ...fullOverlays, stripes: (fullOverlays.stripes * frameWidth!) / draftWidth! };
      }
      // The GPU also takes a drag whose spatial image is cached but not the planes over
      // it (an earlier point module under a tone curve preserving detail, or a mask
      // feathered whole): they're made again from it, cheaply next to a render here. And
      // one whose detail steps it computes itself (diffuse, equalizer, glow): only the
      // geometry needs to be cached.
      const stages = gpu ? await gpuStages : null;
      const detailOnGpu = !!(stages?.diffuser.usable && stages.equalizer && stages.glow && stages.grain);
      const upgrade =
        isDraft &&
        !!(pool || gpu) &&
        (developer.isSpatialCached(params, full.width, full.height, full.region) ||
          (!!gpu &&
            (developer.isSpatialImageCached(params, full.width, full.height, full.region) ||
              (detailOnGpu && developer.isDetailOffloadable(params, full.width, full.height, full.region)))));
      const frame =
        (pool || gpu) && (!isDraft || upgrade)
          ? await (async () => {
              await offloadDetail(developer!, params, full.width, full.height, full.region, msg.gpu);
              mark('detail');
              // The overlays that read an instance's input: the GPU paints them over its
              // frame when it can. Unless another recipe's overlays go on it (a compared
              // render), it draws the frame into a bitmap, clipping and all: it never
              // comes back here, but for the scope's samples.
              const o = fullOverlays;
              const inputOverlays = o.mask || o.toneCurve || o.toneRange ? JSON.stringify(o) : undefined;
              const present = fromRecipe
                ? undefined
                : {
                    space: msg.display,
                    clipping: o.display || o.sensor ? JSON.stringify(o) : undefined,
                    scope: !!msg.scope && msg.scope.width > 0 && msg.scope.height > 0,
                  };
              const onGpu = gpu?.render(
                developer!,
                params,
                full.width,
                full.height,
                full.region,
                inputOverlays,
                present,
              );
              if (onGpu) return { ...onGpu, engine: 'gpu' as const };
              const onPool = await pool?.render(developer!, params, msg.display, full.width, full.height, full.region);
              mark('pool');
              return onPool && { ...onPool, overlaid: false, bitmap: undefined, engine: 'pool' as const };
            })()
          : null;
      if (frame?.bitmap) {
        const { width, height, bitmap, samples, engine } = frame;
        const scope = samples ? drawScope(samples.data, samples.width, samples.height) : null;
        mark('scope');
        await rendered(bitmap, width, height, scope, engine);
        return;
      }
      if (frame) {
        const { width, height, data, engine, overlaid } = frame;
        let overlays: Overlays = fullOverlays;
        if (overlaid) overlays = { ...overlays, mask: undefined, toneCurve: undefined, toneRange: undefined };
        const scope = drawScope(data, width, height);
        paintFromRecipe(data, width, height, full.width, full.height, full.region);
        if (overlays.display || overlays.sensor || overlays.mask || overlays.toneCurve || overlays.toneRange) {
          const json = JSON.stringify(overlays);
          developer.paintOverlays(params, full.width, full.height, data, width, height, json, full.region);
        }
        await rendered(data, width, height, scope, engine);
        return;
      }
      const region = regionArg(msg.region);
      const o = ownOverlays;
      const painted = !!(o.display || o.sensor || o.mask || o.toneCurve || o.toneRange);
      // With a scope, the overlays are painted after it is drawn (as `render` would), and
      // after those of another recipe.
      const split = (painted && !!msg.scope) || !!fromRecipe;
      const overlays = split ? '{}' : JSON.stringify(o);
      await offloadDetail(developer, params, msg.maxWidth, msg.maxHeight, region, msg.gpu);
      mark('detail');
      const img = developer.render(params, msg.maxWidth, msg.maxHeight, overlays, region);
      mark('render');
      const { width, height } = img;
      const data = img.takeData();
      img.free();
      const scope = drawScope(data, width, height);
      paintFromRecipe(data, width, height, msg.maxWidth, msg.maxHeight, region);
      if (split && painted) {
        const json = JSON.stringify(o);
        developer.paintOverlays(params, msg.maxWidth, msg.maxHeight, data, width, height, json, region);
      }
      await rendered(data, width, height, scope, 'cpu');
    } else if (msg.type === 'thumbnail') {
      const img = developer.renderThumbnail(params, msg.maxWidth, msg.maxHeight);
      const { width, height } = img;
      const bitmap = await toBitmap(img.takeData(), width, height);
      img.free();
      post({ type: 'thumbnail', id: msg.id, bitmap, ms: performance.now() - started }, [bitmap]);
    } else if (msg.type === 'autoTuneFilmic') {
      const [white, black] = developer.autoTuneFilmic(params, msg.maxWidth, msg.maxHeight, msg.fit);
      post({
        type: 'autoTunedFilmic',
        id: msg.id,
        white: white ?? null,
        black: black ?? null,
        ms: performance.now() - started,
      });
    } else if (msg.type === 'detectIlluminant') {
      const [x, y] = developer.detectIlluminant(params, msg.instance, msg.maxWidth, msg.maxHeight, msg.method);
      const xy: [number, number] | null = x === undefined || y === undefined ? null : [x, y];
      post({ type: 'detectedIlluminant', id: msg.id, xy, ms: performance.now() - started });
    } else if (msg.type === 'pick') {
      const [w, h, region, area] = pickPlace(developer, params, msg);
      const ms = () => performance.now() - started;
      if (msg.what === 'neutral') {
        const [x, y] = developer.pickNeutral(params, w, h, regionArg(region), msg.instance, area);
        const xy: [number, number] | null = x === undefined || y === undefined ? null : [x, y];
        post({ type: 'picked', id: msg.id, values: null, xy, ms: ms() });
      } else {
        const values = developer.pickMaskValues(params, w, h, regionArg(region), msg.instance, area) ?? null;
        post({ type: 'picked', id: msg.id, values, xy: null, ms: ms() }, values ? [values.buffer as ArrayBuffer] : []);
      }
    } else if (msg.type === 'toneCurveInput') {
      const r = developer.toneCurveInput(params, msg.instance, msg.maxWidth, msg.maxHeight);
      // [fitLow, fitHigh, count, ...count histograms one after the other]
      const count = r[2] ?? 0;
      const size = count ? (r.length - 3) / count : 0;
      const bins = Array.from({ length: count }, (_, k) => Array.from(r.subarray(3 + k * size, 3 + (k + 1) * size)));
      const input = count ? { fit: [r[0]!, r[1]!] as [number, number], bins } : null;
      post({ type: 'toneCurveInput', id: msg.id, input, ms: performance.now() - started });
    } else if (msg.type === 'colorPositions') {
      const positions = colorPositions(developer.colorPositions(params, msg.instance, msg.maxWidth, msg.maxHeight));
      post({ type: 'colorPositions', id: msg.id, positions, ms: performance.now() - started });
    } else if (msg.type === 'detectLines') {
      const lines = JSON.parse(developer.detectLines(params, msg.maxWidth, msg.maxHeight)) as GuideLine[];
      post({ type: 'detectedLines', id: msg.id, lines, ms: performance.now() - started });
    } else if (msg.type === 'fitPerspective') {
      const fit = JSON.parse(
        developer.fitPerspective(params, JSON.stringify(msg.lines), msg.mode),
      ) as PerspectiveCorrection | null;
      post({ type: 'fittedPerspective', id: msg.id, fit, ms: performance.now() - started });
    } else if (msg.type === 'export') {
      await finishDenoise(developer, msg.params, params);
      // Not a full-resolution copy of each step's output.
      developer.keepDetailSteps(false);
      const file = developer.renderExport(params, JSON.stringify(msg.options), JSON.stringify(msg.metadata));
      // Full-resolution renders are large: drop the cache so the next preview rebuilds a small one.
      developer.releaseCache();
      developer.keepDetailSteps(self.name !== 'export');
      post({ type: 'exported', id: msg.id, file: file.buffer as ArrayBuffer, ms: performance.now() - started }, [
        file.buffer as ArrayBuffer,
      ]);
    }
  } catch (err) {
    trapped(err);
    post({ type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) });
  }
}

announceAlive();
