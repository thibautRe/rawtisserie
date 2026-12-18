/**
 * The Modules section's before/after pairs (`src/landing/modules/<id>.{before,after}.avif`):
 * a showcase photo's edit (`MODULE_SHOWS` in `src/landing/moduleShows.ts`) with and without
 * one module's instances, rendered by the pipeline from its original and its current recipe,
 * both through the showcase's share on rawtisserie.com. With `crop` (fractions of the frame),
 * the pair is that part of the photo at 100 %, as raw denoise needs to show. LUTs the recipe
 * uses come through the share too, and raw denoise's model from `models/denoise` (or
 * `DENOISE_MODELS_DIR`). Run again
 * after `npm run build:wasm` when a showcase photo's edit changes:
 *
 *   node apps/web/scripts/landing-modules.ts [out-dir [id…]]
 *
 * Originals are kept in the system's temporary folder between runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Sharp from 'sharp';
import { type EditParams, normalizeEditParams } from '@rawtisserie/pipeline';
import { Developer, initPipeline } from '@rawtisserie/pipeline/node';
import { SHOWCASE } from '../src/landing/handoff.ts';
import { MODULE_SHOWS } from '../src/landing/moduleShows.ts';
import { VERSIONS } from '../src/landing/showcase.ts';

// sharp is the server's (hoisted to the root's node_modules).
const sharp = createRequire(import.meta.url)('sharp') as typeof Sharp;
const out = process.argv[2] ?? fileURLToPath(new URL('../src/landing/modules/', import.meta.url));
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

initPipeline();
mkdirSync(out, { recursive: true });
// Only the ids given after the folder, if any.
const only = process.argv.slice(3);
for (const show of MODULE_SHOWS.filter((m) => !only.length || only.includes(m.id))) {
  const version = VERSIONS[show.photo];
  const detail = await json<{ photoId: string; filename: string; editParams: unknown }>(`${base}/versions/${version}`);
  const after = normalizeEditParams(detail.editParams);
  const without = new Set<string>(show.without);
  const before: EditParams = normalizeEditParams({
    ...after,
    modules: after.modules.filter((m) => !without.has(m.kind)),
  });
  const dev = new Developer(await original(detail.photoId));
  try {
    for (const m of after.modules) {
      if (m.kind !== 'lut' || !m.enabled) continue;
      const id = (m.params as { lut: { id: string } | null }).lut?.id;
      if (id) dev.loadLut(await bytes(`${base}/luts/${id}/data`));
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
      await sharp(pixels, { raw: { width, height, channels: 4 } })
        .removeAlpha()
        .avif({ quality: QUALITY, effort: 6 })
        .toFile(join(out, `${show.id}.${name}.avif`));
      console.log(`${show.id} ${name} (${detail.filename}): ${width}×${height}`);
    }
  } finally {
    dev.free();
  }
}
