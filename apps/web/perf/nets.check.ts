/**
 * Neural nets in the browser (roadmap 4.23's runner, `src/develop/nets/`): each map's net
 * (depth, sky) through the app's worker on WebGPU against onnxruntime-web's CPU, on the
 * golden Sony ARW's `mapInput`, then as maps.
 *
 *   npm run test:nets -w @rawtisserie/web
 *
 * On SwiftShader (Chromium's software Vulkan, what CI gets) by default, the depth net on
 * the input's centre (DEPTH_CROP, 392 px: the whole takes minutes there); WEBGPU=gpu
 * checks the machine's GPU, on the whole. The models are read from DEPTH_MODELS and
 * SKY_MODELS (models/depth, models/sky: ./scripts/fetch-depth-models.sh and
 * fetch-sky-models.sh), served where the app asks for them; PERF_RAW picks the photo. A
 * GPU may round differently (fused multiply-adds, its own kernels): answers within 1 % of
 * their range, and maps a few levels apart at most, which no mask shows.
 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAP_KINDS, MAP_MODELS, type MapKind } from '@rawtisserie/pipeline';
import { type Browser, chromium } from 'playwright';
import { type Plugin, type ViteDevServer, build, createServer, preview } from 'vite';
import type { MapOutcome } from './nets/maps.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const modelsDirs: Record<MapKind, string> = {
  depth: process.env.DEPTH_MODELS ?? fileURLToPath(new URL('../../../models/depth', import.meta.url)),
  sky: process.env.SKY_MODELS ?? fileURLToPath(new URL('../../../models/sky', import.meta.url)),
};
const modelFile = (kind: MapKind) => join(modelsDirs[kind], `${MAP_MODELS[kind]}.onnx`);
const swiftshader = (process.env.WEBGPU ?? 'swiftshader') === 'swiftshader';
/** SwiftShader takes minutes on the whole input: its centre there (DEPTH_CROP, 0 for the whole). */
const crop = Number(process.env.DEPTH_CROP ?? (swiftshader ? 392 : 0));

/**
 * The models where the app asks for them (the server's route), streamed: a page given
 * 99 MB by Playwright's `route.fulfill` closes.
 */
const serveModels = (mount: (path: string, handler: (req: unknown, res: ServerResponse) => void) => void) => {
  for (const kind of MAP_KINDS)
    mount(`/api/net-models/${MAP_MODELS[kind]}`, (_req, res) => {
      res.setHeader('content-type', 'application/octet-stream');
      res.setHeader('content-length', statSync(modelFile(kind)).size);
      createReadStream(modelFile(kind)).pipe(res);
    });
};
const serveModel: Plugin = {
  name: 'net-models',
  configureServer: (s) => serveModels((path, h) => s.middlewares.use(path, h)),
  configurePreviewServer: (s) => serveModels((path, h) => s.middlewares.use(path, h)),
};

let server: ViteDevServer;
let browser: Browser;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  for (const kind of MAP_KINDS)
    assert.ok(existsSync(modelFile(kind)), `No ${modelFile(kind)}: run ./scripts/fetch-${kind}-models.sh.`);
  server = await createServer({ root, logLevel: 'warn', server: { port: 0 }, plugins: [serveModel] });
  await server.listen();
  browser = await chromium.launch({
    channel: 'chromium',
    args: [
      '--enable-unsafe-webgpu',
      ...(swiftshader ? ['--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] : []),
      ...(process.platform === 'linux' ? ['--enable-features=Vulkan'] : []),
    ],
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** How far a GPU's maps may be from the CPU's, by kind (levels of 1023). */
const MAX_LEVELS: Record<MapKind, number> = { depth: 16, sky: 16 };

for (const kind of MAP_KINDS)
  test(`the ${kind} net runs in the browser as on the CPU`, async (t) => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('crash', () => errors.push('the page crashed'));
    page.on('console', (m) => m.type() === 'error' && console.error(m.text()));
    await page.goto(new URL('perf/nets/maps.html', server.resolvedUrls!.local[0]!).href);
    await page.waitForFunction(() => typeof window.mapNet === 'function');
    const o: MapOutcome = await page
      .evaluate(([kind, url, crop]) => window.mapNet(kind, url, crop), [kind, `/@fs${raw}`, crop] as const)
      .catch((err: Error) => assert.fail([err.message, ...errors].join('\n')));
    assert.deepEqual(errors, []);
    t.diagnostic(
      `${o.adapter}: ${o.width}×${o.height}, answers within ${(o.relative * 100).toFixed(3)} % of their range; ` +
        `maps ${o.maxLevels} levels apart at most (${o.meanLevels.toFixed(3)} on average); ` +
        `GPU ${(o.gpuMs / 1000).toFixed(2)} s (with the session), CPU ${(o.cpuMs / 1000).toFixed(1)} s (one thread)`,
    );
    assert.ok(o.relative < 0.01, `answers ${o.relative} of their range apart`);
    assert.ok(o.maxLevels <= MAX_LEVELS[kind], `maps ${o.maxLevels} levels apart`);
    await page.close();
  });

test(
  "the public developer estimates a photo's depth and sky in the browser",
  { skip: swiftshader && 'a GPU only: SwiftShader takes minutes a photo' },
  async (t) => {
    // The app as built (the dev server compiles it for minutes on its first load).
    await build({ root, logLevel: 'error' });
    const built = await preview({ root, logLevel: 'warn', preview: { port: 0 }, plugins: [serveModel] });
    t.after(() => built.close());
    const app = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = [];
    app.on('pageerror', (e) => errors.push(e.message));
    const workers: string[] = [];
    app.on('worker', (w) => workers.push(w.url()));
    // Signed out: no library, so the map is the browser's alone.
    await app.route(/\/api\/(?!net-models\/)/, (route) =>
      route.fulfill({ status: 401, json: { error: 'unauthenticated' } }),
    );
    await app.goto(new URL('develop', built.resolvedUrls!.local[0]!).href);
    await app.locator('input[type="file"]').setInputFiles(raw);
    await app.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
    const start = Date.now();
    await app
      .locator('[data-scope="switch"][data-part="root"]')
      .filter({ has: app.locator('input[aria-label="Exposure mask"]') })
      .locator('[data-part="control"]')
      .click();
    await app.getByRole('button', { name: 'Add a part' }).first().click();
    await app.getByRole('menuitem', { name: /^Depth/ }).click();
    await app.getByText('Estimating depth…').waitFor({ timeout: 10_000 });
    await app.getByText('Estimating depth…').waitFor({ state: 'detached', timeout: 120_000 });
    t.diagnostic(`depth estimated in ${((Date.now() - start) / 1000).toFixed(1)} s (with the model's download)`);
    assert.equal(await app.getByText('Cannot estimate depth').count(), 0, 'the depth map failed');
    const sky = Date.now();
    await app.getByRole('button', { name: 'Add a part' }).first().click();
    await app.getByRole('menuitem', { name: /^Sky/ }).click();
    await app.getByText('Finding the sky…').waitFor({ timeout: 10_000 });
    await app.getByText('Finding the sky…').waitFor({ state: 'detached', timeout: 120_000 });
    t.diagnostic(`sky estimated in ${((Date.now() - sky) / 1000).toFixed(1)} s (with the model's download)`);
    assert.equal(await app.getByText('Cannot find the sky').count(), 0, 'the sky map failed');
    assert.ok(
      workers.some((w) => w.includes('net.worker')),
      `no net worker: ${workers.join(', ')}`,
    );
    assert.deepEqual(errors, []);
  },
);
