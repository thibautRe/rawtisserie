/**
 * Diffuse on the GPU (roadmap 2.8, `src/develop/gpu/diffuse.ts`) against the CPU: every
 * built-in diffuse preset on the golden Sony ARW, at a fitted render's size.
 *
 *   npm run test:gpu-diffuse -w @rawtisserie/web
 *
 * On SwiftShader (Chromium's software Vulkan, what CI gets) the diffused values must be
 * the CPU's, bit for bit. WEBGPU=gpu checks the machine's GPU instead, which may fuse
 * multiply-adds, and iterations compound it: there, renders at most two levels off (the
 * 50 iterations of "Simulate line drawing"; one for the others) in 0.1 % of the values. Either way,
 * handing the CPU's own planes over (`provideDiffuse`) must change nothing. PERF_RAW
 * picks the file; DIFFUSE_SIZE the render's long side (smaller on SwiftShader, which is
 * slow).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type ViteDevServer, createServer } from 'vite';
import type { DiffuseOutcome } from './gpu/diffuse.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const swiftshader = (process.env.WEBGPU ?? 'swiftshader') === 'swiftshader';
const size = Number(process.env.DIFFUSE_SIZE ?? (swiftshader ? 480 : 1344));

let server: ViteDevServer;
let browser: Browser;
let page: Page;
let gpu = '';
let outcomes: DiffuseOutcome[] = [];

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  server = await createServer({ root, logLevel: 'warn', server: { port: 0 } });
  await server.listen();
  const url = server.resolvedUrls!.local[0]!;
  browser = await chromium.launch({
    channel: 'chromium',
    args: [
      '--enable-unsafe-webgpu',
      ...(swiftshader ? ['--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] : []),
      // Chromium's WebGPU runs on Vulkan there (SwiftShader's, without a GPU).
      ...(process.platform === 'linux' ? ['--enable-features=Vulkan'] : []),
    ],
  });
  page = await browser.newPage();
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && console.error(m.text()));
  await page.goto(new URL('perf/gpu/diffuse.html', url).href);
  await page.waitForFunction(() => typeof window.diffuseParity === 'function');
  ({ gpu, outcomes } = await page.evaluate(([rawUrl, size]) => window.diffuseParity(rawUrl, size, size), [
    `/@fs${raw}`,
    size,
  ] as const));
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test('diffuse on the GPU renders what the CPU does', (t) => {
  t.diagnostic(`GPU: ${gpu}`);
  assert.ok(outcomes.length, 'no WebGPU, or no diffuse preset ran');
  const failures: string[] = [];
  for (const o of outcomes) {
    t.diagnostic(
      `${o.name} (${o.width}×${o.height}, ${o.iterations} it., ${o.bands} bands): ` +
        `${o.differing} of ${o.pixels} values differ (by ${o.max} at most; handed over ${o.handOver}), relative ${o.relative.toExponential(1)}; ` +
        `GPU ${o.gpuMs.toFixed(0)} ms, CPU ${o.cpuMs.toFixed(0)} ms (one thread)`,
    );
    if (o.handOver) failures.push(`${o.name}: the CPU's own planes handed over move the render by ${o.handOver}`);
    if (swiftshader ? o.relative !== 0 : o.max > 2 || o.differing > o.pixels / 1000)
      failures.push(`${o.name}: ${o.differing} values differ, by ${o.max} at most (relative ${o.relative})`);
  }
  assert.deepEqual(failures, []);
});
