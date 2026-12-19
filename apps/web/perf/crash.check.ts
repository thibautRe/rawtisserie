/**
 * The developer recovering from a crash of its pipeline (WebAssembly trapping: out of
 * memory, mostly), in a real browser, on the production build of the public `/develop`
 * page. The pipeline worker is made to trap on its next message (`crashNext`); the
 * backend starts another worker, opens the photo again in it, and the developer goes on.
 *
 *   npm run test:crash -w @rawtisserie/web
 *
 * PERF_RAW picks the file (default: the golden Sony ARW, see scripts/fetch-golden-raws.sh).
 * Raw denoise's models are read from DENOISE_MODELS (models/denoise:
 * ./scripts/fetch-denoise-models.sh models/denoise quarter); its case is skipped without.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, type Worker, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const PORT = 4190;
const models = process.env.DENOISE_MODELS ?? fileURLToPath(new URL('../../../models/denoise', import.meta.url));

let server: PreviewServer;
let browser: Browser;
let page: Page;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({ channel: 'chromium' });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  await page.route('**/api/**', (route) => {
    const model = /\/api\/denoise-models\/([\w-]+)$/.exec(route.request().url())?.[1];
    const file = model && `${models}/${model}.anselnn`;
    if (file && existsSync(file)) return route.fulfill({ status: 200, body: readFileSync(file) });
    return route.fulfill({ status: 401, json: { error: 'unauthenticated' } });
  });
  await page.goto(`http://localhost:${PORT}/develop`);
  await page.locator('input[type="file"]').setInputFiles(raw);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  await page.waitForTimeout(1500);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** The pipeline worker alive now (the page's, `name: 'pipeline'`). */
async function pipelineWorker(): Promise<Worker> {
  for (const w of page.workers()) {
    const name = await w.evaluate(() => self.name).catch(() => null);
    if (name === 'pipeline') return w;
  }
  throw new Error('No pipeline worker');
}

/** Its next message traps, as WebAssembly does when it runs out of memory. */
const crashNext = async (w: Worker) =>
  w.evaluate(() => void ((self as unknown as { crashNext: boolean }).crashNext = true));

async function exportJpeg() {
  await page.getByRole('button', { name: 'Export', exact: true }).first().click();
  await page.getByRole('button', { name: /^Export / }).click();
}

/** Waits for a pipeline worker other than `before`. */
async function anotherWorker(before: Worker): Promise<Worker> {
  for (let i = 0; i < 150; i++) {
    const now = await pipelineWorker().catch(() => null);
    if (now && now !== before) return now;
    await page.waitForTimeout(200);
  }
  throw new Error('No new pipeline worker');
}

test('an export that crashes says it ran out of memory, and the next one works', async () => {
  const first = await pipelineWorker();
  await crashNext(first);
  await exportJpeg();
  await page.getByText(/The export ran out of memory/).waitFor({ timeout: 30_000 });
  // Another worker, with the photo opened again: the export now goes through.
  await anotherWorker(first);
  const download = page.waitForEvent('download', { timeout: 120_000 });
  await exportJpeg();
  assert.match((await download).suggestedFilename(), /\.jpe?g$/i);
});

test('a render that crashes renders again once the photo is opened again', async () => {
  const before = await pipelineWorker();
  await crashNext(before);
  // Any edit renders: exposure's slider by the keyboard.
  await page.getByRole('slider', { name: 'Exposure' }).first().focus();
  await page.keyboard.press('ArrowRight');
  await anotherWorker(before);
  // Rendered again: the error a failed render shows under the image never stays.
  await page.waitForFunction(() => !document.body.innerText.includes('ran out of memory'), undefined, {
    timeout: 30_000,
  });
  await page.waitForTimeout(2000);
  assert.ok(!(await page.locator('body').innerText()).includes('ran out of memory'));
  // And the photo is there to read: the pixel under the pointer.
  const box = (await page.locator('canvas[data-image="edited"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await page.locator('[data-pixel-readout]').waitFor({ timeout: 30_000 });
});

test('raw denoise done before a crash is taken back, not denoised again', async (t) => {
  if (!existsSync(`${models}/denoise-quarter-multi-v1.anselnn`)) return t.skip('no denoise models');
  await page
    .getByRole('checkbox', { name: /Enable .*denoise/i })
    .first()
    .click({ force: true });
  const working = page.locator('[data-denoise-working]');
  await working.first().waitFor({ timeout: 60_000 });
  await working.first().waitFor({ state: 'detached', timeout: 600_000 });

  const before = await pipelineWorker();
  await crashNext(before);
  await page.getByRole('slider', { name: 'Exposure' }).first().focus();
  await page.keyboard.press('ArrowRight');
  await anotherWorker(before);
  // The new worker asks for a kept denoise (the backend's own, `keptHere`) and has it:
  // it looks for it a moment, and never denoises.
  const seen = new Set<string>();
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    for (const text of await working.allInnerTexts()) seen.add(text);
    await page.waitForTimeout(100);
  }
  assert.ok(![...seen].some((s) => s.includes('Denoising')), [...seen].join(' | '));
  assert.equal(await working.count(), 0, 'still working');
});
