/**
 * The point pass on the GPU (roadmap 2.8, `src/develop/gpu/`) gives the CPU's bytes:
 * the photo's starting recipe (sRGB and Display P3, a zoomed-in region, highlights past
 * filmic's table that the CPU fills in) and every golden recipe, rendered both ways on
 * the golden Sony ARW. Recipes the shaders don't cover yet are listed, not failed.
 *
 *   npm run test:gpu -w @rawtisserie/web
 *
 * On SwiftShader (Chromium's software WebGL, what CI gets) the bytes must be identical.
 * ANGLE=metal (or another backend: `d3d11-warp` on Windows, `gpu-windows.yml`) checks a real GPU instead, which may compile with fast
 * maths: there, at most one level off in 0.1 % of the pixels. PERF_RAW picks the file.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type ViteDevServer, createServer } from 'vite';
import type { Outcome } from './gpu/parity.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const recipes = fileURLToPath(new URL('../../../crates/pipeline/tests/golden/recipes/', import.meta.url));
/** Vite's address for it, on Windows too (`C:\\…`). */
const rawUrl = `/@fs/${raw.replaceAll('\\', '/').replace(/^\//, '')}`;
const angle = process.env.ANGLE ?? 'swiftshader';
const exact = angle === 'swiftshader';

let server: ViteDevServer;
let browser: Browser;
let page: Page;
let renderer = '';
let outcomes: Outcome[] = [];

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  server = await createServer({ root, logLevel: 'warn', server: { port: 0 } });
  await server.listen();
  const url = server.resolvedUrls!.local[0]!;
  browser = await chromium.launch({
    channel: 'chromium',
    args: [`--use-angle=${angle}`, '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  page = await browser.newPage();
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  await page.goto(new URL('perf/gpu/index.html', url).href);
  await page.waitForFunction(() => typeof window.parity === 'function');
  const golden = readdirSync(recipes)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const { recipe, size } = JSON.parse(readFileSync(recipes + f, 'utf8')) as { recipe: unknown; size: number };
      return { name: f.replace('.json', ''), recipe, size };
    });
  ({ renderer, outcomes } = await page.evaluate(([rawUrl, golden]) => window.parity(rawUrl, golden), [
    rawUrl,
    golden,
  ] as const));
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** Outcomes of a case's other runs: on synthetic pixels, presented, its scope's samples. */
const derived = (name: string) => /\((synthetic|presented|scope samples)\)$/.test(name);

test('the GPU renders what the CPU does', (t) => {
  t.diagnostic(renderer);
  // Every case reported, then every failure.
  const failures: string[] = [];
  for (const o of outcomes) {
    if (o.refusal) {
      t.diagnostic(`${o.name}: on the CPU (${o.refusal})`);
      continue;
    }
    t.diagnostic(
      `${o.name}: ${o.differing} of ${o.pixels} pixels differ (by ${o.max} at most);` +
        ` GPU ${o.gpuMs.toFixed(1)} ms, CPU ${o.cpuMs.toFixed(1)} ms`,
    );
    // A GPU that fuses multiply-adds (Metal) rounds a few pixels to the next level;
    // synthetic pixels sit on levels' edges more often than a photo's.
    // Overlays are display-only, and use the GPU's log2 and exp where Rust uses std's: a
    // level off here and there, on any GPU.
    // Display P3 after LUTs converts with pow (Looks::to_output), which no GPU rounds as
    // Rust's powf does.
    const overlay = o.name.startsWith('overlay: ') || (o.name.startsWith('LUT') && o.name.includes('Display P3'));
    const share = o.name.endsWith('(synthetic)') || overlay ? 0.005 : 0.001;
    // A hue on a degree's edge takes the next degree's colour there.
    const maxLevels = o.name.startsWith('overlay: hue values') ? 4 : 1;
    if (exact && !overlay ? o.differing > 0 : o.max > maxLevels || o.differing > o.pixels * share)
      failures.push(`${o.name}: ${o.differing} pixels differ, by up to ${o.max}`);
  }
  assert.deepEqual(failures, [], exact ? 'SwiftShader must give the CPU’s bytes' : 'at most one level off');
});

test('every case is presented on the GPU, clipping included', () => {
  const cases = outcomes.filter((o) => !derived(o.name));
  const presented = outcomes.filter((o) => o.name.endsWith('(presented)'));
  for (const c of cases)
    assert.ok(
      presented.some((p) => p.name === `${c.name} (presented)`),
      c.name,
    );
  for (const p of presented) assert.equal(p.refusal, null, `${p.name}: ${p.refusal}`);
  assert.equal(presented.filter((o) => o.name.startsWith('clipping: ')).length, 7);
});

test('colour calibration and colour balance run on the GPU, whatever their settings', () => {
  const mixers = outcomes.filter((o) => /^(calibration|colour balance)/.test(o.name) && !derived(o.name));
  assert.equal(mixers.length, 15);
  for (const o of mixers) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('colour primaries and the tone curve run on the GPU, every way they read', () => {
  const curves = outcomes.filter((o) => /^(colour primaries|tone curve)/.test(o.name) && !derived(o.name));
  assert.equal(curves.length, 12);
  for (const o of curves) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('every case runs on synthetic pixels too', () => {
  // Overlays aren't in the pass's own render (`renderOnCpu`).
  const photos = outcomes.filter((o) => !o.refusal && !derived(o.name) && !/^(overlay|clipping): /.test(o.name));
  for (const o of photos)
    assert.ok(
      outcomes.some((s) => s.name === `${o.name} (synthetic)`),
      o.name,
    );
});

test('the starting recipe runs on the GPU', () => {
  const starting = outcomes.filter((o) => o.name.startsWith('starting recipe') && !derived(o.name));
  assert.equal(starting.length, 4);
  for (const o of starting) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('nothing falls back because the GPU failed', () => {
  for (const o of outcomes) assert.notEqual(o.refusal, 'failed', o.name);
});

test('masks run on the GPU: each range, every blend mode, on each kind', () => {
  const masks = outcomes.filter((o) => o.name.startsWith('mask: ') && !derived(o.name));
  assert.equal(masks.length, 33);
  for (const o of masks) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('many instances run on the GPU (tables share textures)', () => {
  const many = outcomes.find((o) => o.name === 'many instances');
  assert.equal(many?.refusal, null, many?.refusal ?? 'missing');
});

test('creative LUTs run on the GPU', () => {
  const luts = outcomes.filter((o) => o.name.startsWith('LUT') && !/\((presented|scope samples)\)$/.test(o.name));
  assert.equal(luts.length, 22);
  for (const o of luts) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('overlays that read an instance\u2019s input are painted on the GPU', () => {
  const overlays = outcomes.filter((o) => o.name.startsWith('overlay: ') && !derived(o.name));
  assert.equal(overlays.length, 23);
  for (const o of overlays) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('the tone curve preserving detail runs on the GPU', () => {
  const tones = outcomes.filter((o) => o.name.startsWith('tone planes: ') && !derived(o.name));
  assert.equal(tones.length, 5);
  for (const o of tones) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('filmic runs on the GPU exactly too, and the output without it', () => {
  const filmic = outcomes.filter((o) => /^(filmic exactly|without filmic)/.test(o.name) && !derived(o.name));
  assert.equal(filmic.length, 9);
  for (const o of filmic) assert.equal(o.refusal, null, `${o.name}: ${o.refusal}`);
});

test('a GPU that renders wrong colours is left, without showing a frame', async () => {
  const { rendered, usable, fault } = await page.evaluate((rawUrl) => window.wrongGpu(rawUrl), rawUrl);
  assert.equal(rendered, false);
  assert.equal(usable, false);
  assert.match(fault ?? '', /pixels wrong/);
});
