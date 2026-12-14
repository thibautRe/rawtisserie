/**
 * The gallery's "before" images (`src/landing/samples/<id>.before.avif`): each showcase
 * photo as it comes off the sensor, framed as its edit is. Its original and its current
 * recipe come through the showcase's share on rawtisserie.com (`SHOWCASE`, `VERSIONS`);
 * the recipe keeps only its framing (lens correction and geometry: compare's
 * `FRAMING_KINDS`, so the two line up), rendered by the pipeline and sized exactly as the
 * edit beside it (`<id>.avif`). Run again after `npm run build:wasm` when a showcase
 * photo's edit or framing changes:
 *
 *   node apps/web/scripts/landing-befores.ts
 *
 * Originals are kept in the system's temporary folder between runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Sharp from 'sharp';
import { normalizeEditParams } from '@rawtisserie/pipeline';
import { Developer, initPipeline } from '@rawtisserie/pipeline/node';
import { SHOWCASE } from '../src/landing/handoff.ts';
import { VERSIONS } from '../src/landing/showcase.ts';

// sharp is the server's (hoisted to the root's node_modules).
const sharp = createRequire(import.meta.url)('sharp') as typeof Sharp;
const samples = fileURLToPath(new URL('../src/landing/samples/', import.meta.url));
const cache = join(tmpdir(), 'rawtisserie-landing-originals');
const base = `${SHOWCASE.origin}/api/shared/${SHOWCASE.share}`;
/** The modules a "before" keeps: what frames the photo (as compare's `FRAMING_KINDS`). */
const FRAMING = new Set(['lens', 'geometry']);
/** The edits' quality (`samples.ts`: library renders, re-encoded). */
const QUALITY = 60;

async function json<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function original(photoId: string): Promise<Uint8Array> {
  const file = join(cache, photoId);
  if (existsSync(file)) return readFileSync(file);
  const res = await fetch(`${base}/photos/${photoId}/original`);
  if (!res.ok) throw new Error(`original ${photoId}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, bytes);
  return bytes;
}

initPipeline();
for (const [id, version] of Object.entries(VERSIONS)) {
  const detail = await json<{ photoId: string; filename: string; editParams: unknown }>(`${base}/versions/${version}`);
  const recipe = normalizeEditParams(detail.editParams);
  const before = normalizeEditParams({ ...recipe, modules: recipe.modules.filter((m) => FRAMING.has(m.kind)) });
  const edited = await sharp(`${samples}${id}.avif`).metadata();
  const dev = new Developer(await original(detail.photoId));
  try {
    const img = dev.renderFinal(JSON.stringify(before), edited.width, edited.height);
    const { width, height } = img;
    const pixels = img.takeData();
    img.free();
    const avif = await sharp(pixels, { raw: { width, height, channels: 4 } })
      .removeAlpha()
      .resize(edited.width, edited.height, { fit: 'fill' })
      .avif({ quality: QUALITY, effort: 6 })
      .toBuffer();
    writeFileSync(`${samples}${id}.before.avif`, avif);
    const kept = before.modules.map((m) => m.kind).join(', ') || 'nothing';
    console.log(`${id} (${detail.filename}): ${width}×${height} → ${edited.width}×${edited.height}, kept ${kept}`);
  } finally {
    dev.free();
  }
}
