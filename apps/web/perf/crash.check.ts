/**
 * The developer recovering from a crash of its pipeline (WebAssembly trapping: out of
 * memory, mostly), in a real browser, on the production build of the public `/develop`
 * page. The pipeline worker is made to trap on its next message (`crashNext`); the
 * backend starts another worker, opens the photo again in it, and the developer goes on.
 *
 *   npm run test:crash -w @rawtisserie/web
 *
 * PERF_RAW picks the file (default: the golden Sony ARW, see scripts/fetch-golden-raws.sh).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, type Worker, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const PORT = 4190;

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
  await page.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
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
