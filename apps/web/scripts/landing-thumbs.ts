/**
 * The samples' thumbnails (`src/landing/samples/<id>.thumb.avif`), in the public
 * developer's sample picker: where it starts each sample, as a new import would (the default recipe, auto-tuned), in its
 * framing (`sampleFraming.ts`), rendered at 480 px and encoded as the server's render
 * worker does. Run again when the start changes (the default recipe, the auto-tune), after
 * `npm run build:wasm`:
 *
 *   node apps/web/scripts/landing-thumbs.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type Sharp from 'sharp';
import { defaultRecipe, developerMeasures, resolveAutoTunes, updateInstance } from '@rawtisserie/pipeline';
import { Developer, initPipeline, readMetadata } from '@rawtisserie/pipeline/node';
import { FRAMING } from '../src/landing/sampleFraming.ts';

// sharp is the server's (hoisted to the root's node_modules).
const sharp = createRequire(import.meta.url)('sharp') as typeof Sharp;
const samples = fileURLToPath(new URL('../src/landing/samples/', import.meta.url));
/** The server's thumbnails' size and quality (`RENDER_SIZES.thumb`, the render queue's `QUALITY`). */
const SIZE = 480;
const QUALITY = 65;

initPipeline();
for (const [id, geometry] of Object.entries(FRAMING)) {
  const bytes = readFileSync(`${samples}${id}.dng`);
  const dev = new Developer(bytes);
  try {
    // Without lensfun (too small to tell), framed, then auto-tuned.
    let recipe = defaultRecipe(JSON.parse(readMetadata(bytes)));
    if (geometry) recipe = updateInstance(recipe, 'geometry', 'geometry', { params: geometry });
    const start = await resolveAutoTunes(recipe, developerMeasures(dev));
    const img = dev.renderFinal(JSON.stringify(start), SIZE, SIZE);
    const { width, height } = img;
    const pixels = img.takeData();
    img.free();
    const avif = await sharp(pixels, { raw: { width, height, channels: 4 } })
      .removeAlpha()
      .avif({ quality: QUALITY, effort: 2, chromaSubsampling: '4:2:0' })
      .toBuffer();
    writeFileSync(`${samples}${id}.thumb.avif`, avif);
    const filmic = start.modules.find((m) => m.kind === 'filmic')?.params as {
      whiteExposure: number;
      blackExposure: number;
    };
    console.log(`${id}: ${width}×${height}, white ${filmic.whiteExposure}, black ${filmic.blackExposure}`);
  } finally {
    dev.free();
  }
}
