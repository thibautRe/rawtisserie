/**
 * Worker thread for the culling loupe's zoomed-in views: renders tiles of a version at
 * 100 % (or a power of two below). Keeps the last file decoded, since a zoomed-in view
 * asks for many tiles of the same photo.
 */
import { parentPort } from 'node:worker_threads';
import {
  type EditParams,
  MODULE_KINDS,
  type ModuleKind,
  updateInstance,
  developerMeasures,
  type FocusMap,
  hasPendingAutoTune,
  resolveAutoTunes,
  type SensorMapping,
} from '@rawtisserie/pipeline';
import { Developer, initPipeline } from '@rawtisserie/pipeline/node';
import { readLut } from '../luts/files.ts';
import { storage } from '../storage/index.ts';
import { loadDepth } from './depth.ts';
import { loadExposures } from './exposures.ts';
import { takeKept } from './kept.ts';
import { startingRecipe } from './starting.ts';
import { measureAreas } from './measure.ts';
import { ZOOM_TILE, type ZoomLevels, type ZoomRequest, type ZoomResponse, type ZoomSource } from './zoomTypes.ts';

initPipeline();

/** Only levels finer than the stored preview (2048 px) are worth tiles. */
const PREVIEW_EDGE = 2048;

/** The RAW file decoded last, and the kept denoise taken into it (its key). */
let current: { key: string; dev: Developer; focus?: FocusMap; kept?: string } | null = null;
/**
 * Recipes with pending auto-tunes (roadmap 8.7), resolved: the loupe can ask for tiles
 * before the preview's render has written them into the history.
 */
const resolved = new Map<string, string>();

async function developer(key: string): Promise<Developer> {
  if (current?.key === key) return current.dev;
  current?.dev.free();
  current = null;
  resolved.clear();
  const bytes = await storage.read(key);
  if (!bytes) throw new Error(`Original not found: ${key}`);
  const dev = new Developer(bytes);
  current = { key, dev };
  return dev;
}

async function prepare(source: ZoomSource) {
  const dev = await developer(source.sourceKey);
  for (const id of source.luts) {
    if (dev.hasLut(id)) continue;
    const lut = await readLut(id);
    if (lut) dev.loadLut(lut);
  }
  await loadExposures(dev, source.exposures);
  // The photo's, once per file (recipes without depth ranges don't read it).
  if (source.depth && !dev.hasDepth()) await loadDepth(dev, source.depth);
  const recipe = source.autoDefaults ? await startingRecipe(dev, source.importedEdits, source.userLuts) : source.params;
  // Once per file and key: renders of other recipes read the original still.
  if (source.kept && current && current.kept !== source.kept.key && (await takeKept(dev, recipe, source.kept)))
    current.kept = source.kept.key;
  const params = JSON.stringify(recipe ?? {});
  if (recipe && hasPendingAutoTune(recipe)) {
    if (!resolved.has(params)) {
      resolved.set(params, JSON.stringify(await resolveAutoTunes(recipe, developerMeasures(dev))));
    }
    return { dev, params: resolved.get(params)! };
  }
  return { dev, params };
}

function levels(dev: Developer, params: string): ZoomLevels {
  const [width = 0, height = 0] = dev.outputSize(params, 0, 0);
  const out: ZoomLevels = [{ width, height }];
  for (let n = 1; Math.max(width, height) / 2 ** n > PREVIEW_EDGE; n++) {
    const [w, h] = dev.outputSize(params, Math.ceil(width / 2 ** n), Math.ceil(height / 2 ** n));
    out.push({ width: w!, height: h! });
  }
  return out;
}

/** `full` fitted within `size` on its long side (never above it). */
function fitted(full: { width: number; height: number }, size: number) {
  const k = Math.min(1, size / Math.max(full.width, full.height));
  return { width: Math.max(1, Math.round(full.width * k)), height: Math.max(1, Math.round(full.height * k)) };
}

/**
 * A render of the frame (or of its `region`, as close to 100 % as `size` allows), with
 * the mask overlay asked for, as RGBA8.
 */
function view(dev: Developer, params: string, full: { width: number; height: number }, job: ViewJob) {
  const [x0, y0, x1, y1] = job.region ?? [0, 0, 1, 1];
  const [rw, rh] = [Math.max(x1 - x0, 1e-3), Math.max(y1 - y0, 1e-3)];
  // The frame's size at which the region's long side is `size`.
  const { width, height } = fitted(full, job.size / Math.max(rw, rh));
  const [w = 0, h = 0] = dev.outputSize(params, width, height);
  const region = job.region
    ? (() => {
        const px = Math.max(0, Math.min(w - 1, Math.floor(x0 * w)));
        const py = Math.max(0, Math.min(h - 1, Math.floor(y0 * h)));
        return Uint32Array.from([
          px,
          py,
          Math.max(1, Math.min(w - px, Math.ceil(x1 * w) - px)),
          Math.max(1, Math.min(h - py, Math.ceil(y1 * h) - py)),
        ]);
      })()
    : undefined;
  const overlays = job.overlay
    ? { mask: job.overlay.instance, maskView: { part: job.overlay.part, values: job.overlay.values } }
    : {};
  const img = dev.render(params, w, h, JSON.stringify(overlays), region);
  const rgba = img.takeData();
  return { rgba, width: img.width, height: img.height };
}

type ViewJob = Extract<ZoomRequest, { kind: 'view' }>;

parentPort!.on('message', async (req: ZoomRequest) => {
  let res: ZoomResponse;
  try {
    if (req.kind === 'fast') {
      // Needs the file alone: no recipe, LUTs or photos blended in.
      const dev = await developer(req.source.sourceKey);
      res = { jobId: req.jobId, ok: true, fast: dev.fastCopy() ?? null };
      const transfer = res.fast ? [res.fast.buffer as ArrayBuffer] : [];
      parentPort!.postMessage(res, transfer);
      return;
    }
    if (req.kind === 'depthInput') {
      const dev = await developer(req.source.sourceKey);
      const input = dev.depthInput();
      const depthInput = { width: input.width, height: input.height, pixels: input.pixels };
      input.free();
      res = { jobId: req.jobId, ok: true, depthInput };
      parentPort!.postMessage(res, [depthInput.pixels.buffer as ArrayBuffer]);
      return;
    }
    if (req.kind === 'depthMap') {
      const dev = await developer(req.source.sourceKey);
      const depthMap = dev.depthMap(req.nearness, req.width, req.height);
      // Renders of this file read it from now on.
      dev.loadDepth(depthMap);
      res = { jobId: req.jobId, ok: true, depthMap };
      parentPort!.postMessage(res, [depthMap.buffer as ArrayBuffer]);
      return;
    }
    const { dev, params } = await prepare(req.source);
    const all = levels(dev, params);
    if (req.kind === 'levels') {
      // Measured here for photos rendered before focus areas (or by an older measure).
      let measured: FocusMap | null = null;
      let map = req.source.focus;
      if (!map && current) map = current.focus ??= measured = JSON.parse(dev.focusMap()) as FocusMap;
      const focus = map ? { map, mapping: JSON.parse(dev.sensorMapping(params)) as SensorMapping } : null;
      res = { jobId: req.jobId, ok: true, levels: all, focus, measured };
    } else if (req.kind === 'frame') {
      const mapping = JSON.parse(dev.sensorMapping(params)) as SensorMapping;
      res = { jobId: req.jobId, ok: true, frame: { ...all[0]!, mapping } };
    } else if (req.kind === 'view') {
      res = { jobId: req.jobId, ok: true, ...view(dev, params, all[0]!, req) };
    } else if (req.kind === 'measure') {
      const { width, height } = fitted(all[0]!, req.size);
      const [w = 0, h = 0] = dev.outputSize(params, width, height);
      // A kind with no instance yet: measured where a new one would go (switched off).
      const recipe = JSON.parse(params) as EditParams;
      const missing =
        Array.isArray(recipe.modules) &&
        !recipe.modules.some((m) => m.id === req.instance) &&
        (MODULE_KINDS as readonly string[]).includes(req.instance);
      const measured = missing
        ? JSON.stringify(updateInstance(recipe, req.instance as ModuleKind, req.instance, { enabled: false }))
        : params;
      const values = dev.maskMeasures(measured, width, height, req.instance);
      if (!values) {
        res = { jobId: req.jobId, ok: false, error: 'No maskable module with that id', notFound: true };
      } else {
        res = { jobId: req.jobId, ok: true, areas: measureAreas(values, w, h, req.areas) };
      }
    } else {
      const level = all[req.level];
      const x = req.col * ZOOM_TILE;
      const y = req.row * ZOOM_TILE;
      if (!level || x >= level.width || y >= level.height) {
        res = { jobId: req.jobId, ok: false, error: 'No such tile', notFound: true };
      } else {
        const region = [x, y, Math.min(ZOOM_TILE, level.width - x), Math.min(ZOOM_TILE, level.height - y)];
        const jpeg = dev.renderJpeg(params, level.width, level.height, req.quality, Uint32Array.from(region));
        res = { jobId: req.jobId, ok: true, jpeg };
      }
    }
  } catch (err) {
    res = { jobId: req.jobId, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const transfer = 'jpeg' in res ? [res.jpeg.buffer] : 'rgba' in res ? [res.rgba.buffer] : [];
  parentPort!.postMessage(res, transfer as ArrayBuffer[]);
});
