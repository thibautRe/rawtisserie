/**
 * Raw denoise's nets on the GPU (roadmap 2.8, `packages/pipeline/src/gpuDenoise.ts`) against the
 * CPU (`nn.rs`), on the golden Sony ARW's centre tile.
 *
 *   npm run test:gpu-denoise -w @rawtisserie/web
 *
 * On SwiftShader (Chromium's software Vulkan, what CI gets) each net's head must be the
 * CPU's, bit for bit, on a crop of a tile's input (the quarter models: SwiftShader is
 * slow). WEBGPU=gpu checks the machine's GPU instead, which may fuse multiply-adds: there,
 * heads within 1e-4 of their largest value, every model, and photos with DENOISE_TILES
 * tiles (2; 0 skips them) denoised both ways rendering at most a level apart. Models are read
 * from DENOISE_MODELS (models/denoise: ./scripts/fetch-denoise-models.sh); PERF_RAW picks
 * the photo, DENOISE_ONLY the models (those whose id contains it), DENOISE_DEV_MODEL the
 * developer's (`large-multi`; the default model otherwise).
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type ViteDevServer, build, createServer, preview } from 'vite';
import type { NetOutcome, TileOutcome } from './gpu/denoise.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const modelsDir = process.env.DENOISE_MODELS ?? fileURLToPath(new URL('../../../models/denoise', import.meta.url));
const swiftshader = (process.env.WEBGPU ?? 'swiftshader') === 'swiftshader';
const tilesCompared = swiftshader ? 0 : Number(process.env.DENOISE_TILES ?? 2);
const crop = Number(process.env.DENOISE_CROP ?? (swiftshader ? 128 : 512));

let server: ViteDevServer;
let browser: Browser;
let models: { id: string; url: string }[] = [];
let parity: Promise<{ gpu: string; nets: NetOutcome[]; tiles: TileOutcome[] }> | null = null;

/** The nets and tiles compared, once (two tests read them). */
function compared() {
  parity ??= (async () => {
    const page: Page = await browser.newPage();
    page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && console.error(m.text()));
    await page.goto(new URL('perf/gpu/denoise.html', server.resolvedUrls!.local[0]!).href);
    await page.waitForFunction(() => typeof window.denoiseParity === 'function');
    return page.evaluate(([rawUrl, models, crop, tiles]) => window.denoiseParity(rawUrl, models, crop, tiles), [
      `/@fs${raw}`,
      models,
      crop,
      tilesCompared,
    ] as const);
  })();
  return parity;
}

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  assert.ok(existsSync(modelsDir), `No models in ${modelsDir}: run ./scripts/fetch-denoise-models.sh.`);
  models = readdirSync(modelsDir)
    .filter((f) => f.endsWith('.anselnn') && (!swiftshader || f.includes('-quarter-')))
    .filter((f) => f.includes(process.env.DENOISE_ONLY ?? ''))
    .sort()
    .map((f) => ({ id: f.replace(/\.anselnn$/, ''), url: `/@fs${join(modelsDir, f)}` }));
  assert.ok(models.length, `No models in ${modelsDir}`);
  server = await createServer({ root, logLevel: 'warn', server: { port: 0 } });
  await server.listen();
  browser = await chromium.launch({
    channel: 'chromium',
    args: [
      '--enable-unsafe-webgpu',
      ...(swiftshader ? ['--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] : []),
      // Chromium's WebGPU runs on Vulkan there (SwiftShader's, without a GPU).
      ...(process.platform === 'linux' ? ['--enable-features=Vulkan'] : []),
    ],
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test("raw denoise's nets on the GPU give the CPU's heads", async (t) => {
  const { gpu, nets } = await compared();
  t.diagnostic(`GPU: ${gpu}`);
  assert.ok(nets.length, 'no WebGPU, or no net ran');
  const failures: string[] = [];
  for (const o of nets) {
    t.diagnostic(
      `${o.model} ${o.net} (${o.width}×${o.height}): ${o.differing} of ${o.values} values differ, ` +
        `relative ${o.relative.toExponential(1)}; GPU ${o.gpuMs.toFixed(0)} ms, CPU ${o.cpuMs.toFixed(0)} ms (one thread)`,
    );
    if (swiftshader ? o.differing !== 0 : o.relative > 1e-4)
      failures.push(`${o.model} ${o.net}: ${o.differing} values differ (relative ${o.relative})`);
  }
  assert.deepEqual(failures, []);
});

test(
  'photos denoised on the GPU render as on the CPU',
  { skip: !tilesCompared && 'whole photos on a GPU only' },
  async (t) => {
    const { tiles } = await compared();
    assert.ok(tiles.length, 'no photo denoised');
    const failures: string[] = [];
    for (const o of tiles) {
      t.diagnostic(
        `${o.model}: ${o.tiles} of ${o.total} tiles, relative ${o.relative.toExponential(1)}; ${o.differing} of ${o.pixels} values differ ` +
          `(by ${o.max} at most); a tile ${(o.gpuMs / 1000).toFixed(2)} s on the GPU, ${(o.cpuMs / 1000).toFixed(1)} s on the CPU (one thread)`,
      );
      if (o.max > 1) failures.push(`${o.model}: renders differ by ${o.max}`);
    }
    assert.deepEqual(failures, []);
  },
);

test(
  'the developer denoises on the GPU',
  { skip: swiftshader && 'a GPU only: SwiftShader takes minutes a photo' },
  async (t) => {
    // The app as built (the dev server compiles it for minutes on its first load).
    await build({ root, logLevel: 'error' });
    const built = await preview({ root, logLevel: 'warn', preview: { port: 0 } });
    t.after(() => built.close());
    const app = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    app.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
    await app.route('**/api/**', async (route) => {
      const model = /\/api\/denoise-models\/([\w-]+)$/.exec(new URL(route.request().url()).pathname)?.[1];
      const file = model && join(modelsDir, `${model}.anselnn`);
      if (file && existsSync(file)) await route.fulfill({ path: file, contentType: 'application/octet-stream' });
      else await route.fulfill({ status: 401, json: { error: 'unauthenticated' } });
    });
    await app.goto(new URL('develop', built.resolvedUrls!.local[0]!).href);
    await app.locator('input[type="file"]').setInputFiles(raw);
    await app.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    const start = Date.now();
    await app.locator('[aria-label="Enable Raw denoise"]').first().click({ force: true });
    // DENOISE_DEV_MODEL=large-multi: another model than the default (size-variant).
    const [size, variant] = (process.env.DENOISE_DEV_MODEL ?? '').split('-');
    if (size) await app.getByLabel('Model', { exact: true }).selectOption(size);
    if (variant) await app.getByLabel('Variant', { exact: true }).selectOption(variant);
    // On the graphics card, then done.
    const working = app.locator('[data-denoise-working="gpu"]');
    await working.waitFor({ timeout: 120_000 });
    await working.waitFor({ state: 'detached', timeout: 600_000 });
    t.diagnostic(`denoised on the GPU in ${((Date.now() - start) / 1000).toFixed(1)} s`);
    assert.equal(await app.locator('[data-denoise-working]').count(), 0);
    await app.close();
  },
);
