/**
 * Neural nets in the browser (roadmap 4.23's runner, `src/develop/nets/`): the depth net
 * through the app's worker on WebGPU against onnxruntime-web's CPU, on the golden Sony
 * ARW's `depthInput`, then as maps.
 *
 *   npm run test:nets -w @rawtisserie/web
 *
 * On SwiftShader (Chromium's software Vulkan, what CI gets) by default, on the input's
 * centre (DEPTH_CROP, 392 px: the whole takes minutes there); WEBGPU=gpu checks the
 * machine's GPU, on the whole. The model is read from DEPTH_MODELS (models/depth:
 * ./scripts/fetch-depth-models.sh), served where the app asks for it; PERF_RAW picks the
 * photo. A GPU may round differently (fused multiply-adds, its own kernels): nearness
 * within 1 % of its range, and maps a few levels apart at most, which no mask shows.
 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEPTH_MODEL } from '@rawtisserie/pipeline';
import { type Browser, chromium } from 'playwright';
import { type Plugin, type ViteDevServer, build, createServer, preview } from 'vite';
import type { DepthOutcome } from './nets/depth.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const modelsDir = process.env.DEPTH_MODELS ?? fileURLToPath(new URL('../../../models/depth', import.meta.url));
const modelFile = join(modelsDir, `${DEPTH_MODEL}.onnx`);
const swiftshader = (process.env.WEBGPU ?? 'swiftshader') === 'swiftshader';
/** SwiftShader takes minutes on the whole input: its centre there (DEPTH_CROP, 0 for the whole). */
const crop = Number(process.env.DEPTH_CROP ?? (swiftshader ? 392 : 0));

/**
 * The model where the app asks for it (the server's route), streamed: a page given 99 MB
 * by Playwright's `route.fulfill` closes.
 */
const serveModel: Plugin = {
  name: 'net-models',
  configureServer(s) {
    s.middlewares.use(`/api/net-models/${DEPTH_MODEL}`, (_req, res) => {
      res.setHeader('content-type', 'application/octet-stream');
      res.setHeader('content-length', statSync(modelFile).size);
      createReadStream(modelFile).pipe(res);
    });
  },
  configurePreviewServer(s) {
    s.middlewares.use(`/api/net-models/${DEPTH_MODEL}`, (_req, res) => {
      res.setHeader('content-type', 'application/octet-stream');
      res.setHeader('content-length', statSync(modelFile).size);
      createReadStream(modelFile).pipe(res);
    });
  },
};

let server: ViteDevServer;
let browser: Browser;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  assert.ok(existsSync(modelFile), `No ${modelFile}: run ./scripts/fetch-depth-models.sh.`);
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

test('the depth net runs in the browser as on the CPU', async (t) => {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('crash', () => errors.push('the page crashed'));
  page.on('console', (m) => m.type() === 'error' && console.error(m.text()));
  await page.goto(new URL('perf/nets/depth.html', server.resolvedUrls!.local[0]!).href);
  await page.waitForFunction(() => typeof window.depthNet === 'function');
  const o: DepthOutcome = await page
    .evaluate(([url, crop]) => window.depthNet(url, crop), [`/@fs${raw}`, crop] as const)
    .catch((err: Error) => assert.fail([err.message, ...errors].join('\n')));
  assert.deepEqual(errors, []);
  t.diagnostic(
    `${o.adapter}: ${o.width}×${o.height}, nearness within ${(o.relative * 100).toFixed(3)} % of its range; ` +
      `maps ${o.maxLevels} levels apart at most (${o.meanLevels.toFixed(3)} on average); ` +
      `GPU ${(o.gpuMs / 1000).toFixed(2)} s (with the session), CPU ${(o.cpuMs / 1000).toFixed(1)} s (one thread)`,
  );
  assert.ok(o.relative < 0.01, `nearness ${o.relative} of its range apart`);
  assert.ok(o.maxLevels <= 16, `maps ${o.maxLevels} levels apart`);
});

test(
  "the public developer estimates a photo's depth in the browser",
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
    t.diagnostic(`estimated in ${((Date.now() - start) / 1000).toFixed(1)} s (with the model's download)`);
    assert.equal(await app.getByText('Cannot estimate depth').count(), 0, 'the map failed');
    assert.ok(
      workers.some((w) => w.includes('net.worker')),
      `no net worker: ${workers.join(', ')}`,
    );
    assert.deepEqual(errors, []);
  },
);
