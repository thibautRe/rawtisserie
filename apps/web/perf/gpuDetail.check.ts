/**
 * The contrast equalizer, glow and film grain on the GPU (roadmap 2.8,
 * `src/develop/gpu/equalizer.ts`, `glow.ts` and `grain.ts`) against the CPU: their built-in presets and a few settings of our own
 * on the golden Sony ARW, at a fitted render's size and zoomed in. Masks feathered whole
 * too, measured on the GPU (`GpuPointPass.measureMask`, WebGL) and feathered by the CPU.
 *
 *   npm run test:gpu-detail -w @rawtisserie/web
 *
 * On SwiftShader (Chromium's software Vulkan, what CI gets) renders must be the CPU's,
 * byte for byte (masks feathered whole: a level off at most, where a mask's range reads
 * the table entry beside the CPU's, at a few pixels in a thousand at most). WEBGPU=gpu checks the machine's GPU instead, which may fuse
 * multiply-adds: there, a level off at most (two where steps stack: an equalizer and two
 * glows; more under strong grain, which multiplies what's before it) in 0.1 % of the values. PERF_RAW picks the
 * file; DETAIL_SIZE the render's long side (smaller on SwiftShader, which is slow).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type ViteDevServer, createServer } from 'vite';
import type { DetailOutcome } from './gpu/detail.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const swiftshader = (process.env.WEBGPU ?? 'swiftshader') === 'swiftshader';
const size = Number(process.env.DETAIL_SIZE ?? (swiftshader ? 480 : 1800));

let server: ViteDevServer;
let browser: Browser;
let page: Page;
let gpu = '';
let outcomes: DetailOutcome[] = [];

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
  await page.goto(new URL('perf/gpu/detail.html', url).href);
  await page.waitForFunction(() => typeof window.detailParity === 'function');
  ({ gpu, outcomes } = await page.evaluate(([rawUrl, size]) => window.detailParity(rawUrl, size), [
    `/@fs${raw}`,
    size,
  ] as const));
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test('the equalizer, glow, grain and feathered masks on the GPU render what the CPU does', (t) => {
  t.diagnostic(`GPU: ${gpu}`);
  assert.ok(outcomes.length, 'no WebGPU');
  const failures: string[] = [];
  for (const o of outcomes) {
    t.diagnostic(
      `${o.name} (${o.jobs.join(', ') || 'no job'}): ${o.differing} of ${o.pixels} values differ (by ${o.max} at most); ` +
        `render ${o.gpuMs.toFixed(0)} ms with the GPU, ${o.cpuMs.toFixed(0)} ms without`,
    );
    if (o.masks)
      t.diagnostic(
        `  masks: ${o.masks.differing} of ${o.masks.values} measured values differ, by ${o.masks.max.toPrecision(2)} at most`,
      );
    if (swiftshader ? o.max > (o.swiftshaderLevels ?? 0) : o.max > (o.levels ?? 2) || o.differing > o.pixels / 1000)
      failures.push(`${o.name}: ${o.differing} values differ, by ${o.max} at most`);
    if (o.masks && o.masks.differing > o.masks.values / 1000)
      failures.push(`${o.name}: ${o.masks.differing} measured mask values differ`);
  }
  // Streaks and motion glows stay on the CPU; everything else ran on the GPU.
  for (const o of outcomes)
    if (!/streak|motion/i.test(o.name) && !o.jobs.length) failures.push(`${o.name}: no job ran on the GPU`);
  assert.deepEqual(failures, []);
});
