/**
 * The Modules section's before/after pairs (`src/landing/modules/<id>.{before,after}.avif`):
 * a showcase photo's edit (`MODULE_SHOWS` in `src/landing/moduleShows.ts`) with and without
 * one module's instances, rendered by the pipeline from its original and its current recipe,
 * both through the showcase's share on rawtisserie.com (with `modules`, that recipe's
 * instances of their kinds replaced by them, auto-tunes resolved). With `crop` (fractions of the frame),
 * the pair is that part of the photo at 100 %, as raw denoise needs to show. LUTs the recipe
 * uses come through the share too, and raw denoise's model from `models/denoise` (or
 * `DENOISE_MODELS_DIR`). Run again
 * after `npm run build:wasm` when a showcase photo's edit changes:
 *
 *   node apps/web/scripts/landing-modules.ts [out-dir [id…]]
 *
 * A show that's slow to render on the CPU (raw denoise over a whole frame) can come from
 * exports instead: with `EXPORTS=dir`, `dir/<id>.before.*` and `dir/<id>.after.*` (full
 * frames, exported from the app as the show describes them) are cropped and zoomed as the
 * show says, and nothing is rendered for it.
 *
 * Originals are kept in the system's temporary folder between runs.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Sharp from 'sharp';
import {
  type EditParams,
  developerMeasures,
  isBuiltinLut,
  normalizeEditParams,
  resolveAutoTunes,
} from '@rawtisserie/pipeline';
import { Developer, builtinLutUrl, initPipeline } from '@rawtisserie/pipeline/node';
import { SHOWCASE } from '../src/landing/handoff.ts';
import { MODULE_SHOWS } from '../src/landing/moduleShows.ts';
import { VERSIONS } from '../src/landing/showcase.ts';

// sharp is the server's (hoisted to the root's node_modules).
const sharp = createRequire(import.meta.url)('sharp') as typeof Sharp;
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const out = resolve(process.argv[2] ?? fileURLToPath(new URL('../src/landing/modules/', import.meta.url)));
// Files are written under it: keep them in the repository.
if (relative(repository, out).startsWith('..') || isAbsolute(relative(repository, out)))
  throw new Error(`${out} isn't in the repository (${repository})`);
// As the server's (`DENOISE_MODELS_DIR`), `models/denoise` by default (`scripts/fetch-denoise-models.sh`).
const models = process.env.DENOISE_MODELS_DIR ?? fileURLToPath(new URL('../../../models/denoise/', import.meta.url));
const cache = join(tmpdir(), 'rawtisserie-landing-originals');
const base = `${SHOWCASE.origin}/api/shared/${SHOWCASE.share}`;
/** The pairs' longer side, in pixels (a crop is its own size: 100 %). */
const SIZE = 1000;
const QUALITY = 62;

async function json<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function bytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function original(photoId: string): Promise<Uint8Array> {
  const file = join(cache, photoId);
  if (existsSync(file)) return readFileSync(file);
  const data = await bytes(`${base}/photos/${photoId}/original`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, data);
  return data;
}

/** The recipe's raw denoise, done now (as the server's export worker does it). */
function denoise(dev: Developer, recipe: string) {
  for (let tries = 0; tries < 3; tries++) {
    const status = JSON.parse(dev.denoiseStatus(recipe)) as { state: string; model?: string };
    if (status.state === 'needsModel' && status.model)
      dev.loadDenoiseModel(status.model, readFileSync(join(models, `${status.model}.anselnn`)));
    else if (status.state === 'pending') dev.denoiseNow(recipe);
    else return;
  }
}

/** The export of a show's side in `EXPORTS`, if there is one. */
function exported(id: string, side: string): string | undefined {
  const dir = process.env.EXPORTS;
  if (!dir) return undefined;
  const name = readdirSync(dir).find((f) => f.startsWith(`${id}.${side}.`));
  return name && join(dir, name);
}

/** A show's side from an exported full frame: its crop, zoomed. */
async function fromExport(show: (typeof MODULE_SHOWS)[number], file: string, out: string) {
  let image = sharp(file).rotate();
  const { width, height } = await image.metadata();
  if (show.crop) {
    const [x, y, w, h] = show.crop;
    image = sharp(
      await image
        .extract({
          left: Math.round(x * width),
          top: Math.round(y * height),
          width: Math.round(w * width),
          height: Math.round(h * height),
        })
        .toBuffer(),
    );
  }
  const zoom = show.zoom ?? 1;
  const meta = await image.metadata();
  await image
    .resize((meta.width ?? 0) * zoom, (meta.height ?? 0) * zoom, { kernel: 'nearest' })
    .avif({ quality: QUALITY, effort: 6 })
    .toFile(out);
  console.log(`${show.id} from ${file}`);
}

initPipeline();
mkdirSync(out, { recursive: true });
// Only the ids given after the folder, if any.
const only = process.argv.slice(3);
for (const show of MODULE_SHOWS.filter((m) => !only.length || only.includes(m.id))) {
  const exports = [exported(show.id, 'before'), exported(show.id, 'after')];
  if (exports[0] && exports[1]) {
    await fromExport(show, exports[0], join(out, `${show.id}.before.avif`));
    await fromExport(show, exports[1], join(out, `${show.id}.after.avif`));
    continue;
  }
  const version = VERSIONS[show.photo];
  const detail = await json<{ photoId: string; filename: string; editParams: unknown }>(`${base}/versions/${version}`);
  const recipe = normalizeEditParams(detail.editParams);
  const replaced = new Set(show.modules?.map((m) => m.kind));
  const dev = new Developer(await original(detail.photoId));
  try {
    const after = await resolveAutoTunes(
      normalizeEditParams({
        ...recipe,
        modules: [...recipe.modules.filter((m) => !replaced.has(m.kind)), ...(show.modules ?? [])],
      }),
      developerMeasures(dev),
    );
    const without = new Set<string>(show.without);
    const before: EditParams = normalizeEditParams({
      ...after,
      modules: after.modules.filter((m) => !without.has(m.kind)),
    });
    for (const m of after.modules) {
      if (m.kind !== 'lut' || !m.enabled) continue;
      const id = (m.params as { lut: { id: string } | null }).lut?.id;
      if (id && isBuiltinLut(id)) dev.loadLut(readFileSync(builtinLutUrl(id)));
      else if (id) dev.loadLut(await bytes(`${base}/luts/${id}/data`));
    }
    const meta = JSON.parse(dev.metadata()) as { width: number; height: number };
    for (const [name, recipe] of [
      ['before', before],
      ['after', after],
    ] as const) {
      const text = JSON.stringify(recipe);
      denoise(dev, text);
      let region: Uint32Array | null = null;
      let [w, h] = [SIZE, SIZE];
      if (show.crop) {
        // At 100 %: the whole frame at the sensor's size, and the part of it asked for.
        [w, h] = [meta.width, meta.height];
        const [x, y, cw, ch] = show.crop;
        region = new Uint32Array([Math.round(x * w), Math.round(y * h), Math.round(cw * w), Math.round(ch * h)]);
      }
      const img = dev.renderFinal(text, w, h, region);
      const { width, height } = img;
      const pixels = img.takeData();
      img.free();
      // Zoomed in past 100 %: each pixel made bigger, as sharp as it is.
      const zoom = show.zoom ?? 1;
      await sharp(pixels, { raw: { width, height, channels: 4 } })
        .removeAlpha()
        .resize(width * zoom, height * zoom, { kernel: 'nearest' })
        .avif({ quality: QUALITY, effort: 6 })
        .toFile(join(out, `${show.id}.${name}.avif`));
      console.log(`${show.id} ${name} (${detail.filename}): ${width}×${height}${zoom > 1 ? ` ×${zoom}` : ''}`);
    }
  } finally {
    dev.free();
  }
}
