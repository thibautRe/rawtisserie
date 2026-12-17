/**
 * Speed edit (roadmap 2.6) in a real browser, on the production build of the public
 * `/develop` page: a key held or tapped, the mouse moving or scrolling, Esc, Enter and the
 * key's release, and what lands in the history.
 *
 *   npm run test:speed -w @rawtisserie/web
 *
 * Tests share one page, in order. PERF_RAW picks the file (default: the golden Sony ARW);
 * SPEED_SHOTS=dir saves screenshots.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';
import { HOLD_MS, SPEED_TRACK_PX } from '../src/develop/useSpeedEdit.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const shots = process.env.SPEED_SHOTS;
const PORT = 4186;

let server: PreviewServer;
let browser: Browser;
let page: Page;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  if (shots) mkdirSync(shots, { recursive: true });
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({ channel: 'chromium' });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  await page.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
  await page.goto(`http://localhost:${PORT}/develop`);
  await page.locator('input[type="file"]').setInputFiles(raw);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  // The history (folded at first) shows what each gesture committed.
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.waitForTimeout(1500);
  // The pointer over the image, where an edit starts from.
  await page.mouse.move(600, 500);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const shot = async (name: string) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }));
const bar = () => page.locator('[data-mode-bar="speed"]');

/** The value a module's slider shows (its `nth` with that label), as its thumb says it. */
const valueOf = (module: string, label: string, nth = 0) =>
  page.evaluate(
    ([module, label, nth]) => {
      const block = [...document.querySelectorAll('aside [data-instance]')].find(
        (b) => b.querySelector('h2')?.textContent === module,
      );
      const sliders = [...(block?.querySelectorAll('[data-scope="slider"][data-part="root"]') ?? [])].filter(
        (s) => s.querySelector('[data-part="label"]')?.textContent === label,
      );
      return sliders[nth as number]?.querySelector('[data-part="thumb"]')?.getAttribute('aria-valuetext') ?? null;
    },
    [module, label, nth] as const,
  );
/** The history's entries, newest first. */
const history = () =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[title]')]
      .map((e) => e.title)
      .filter((t) => t.includes('\n'))
      .map((t) => t.split('\n')[0]),
  );
/** What has the focus: a slider's label. */
const focused = () =>
  page.evaluate(() => {
    const slider = document.activeElement?.closest('[data-scope="slider"][data-part="root"]');
    return slider?.querySelector('[data-part="label"]')?.textContent ?? null;
  });
const ev = (text: string | null) => Number.parseFloat(text ?? 'NaN');

test('Q held: the mouse drives exposure, its slider focused; the release commits one entry', async () => {
  const before = ev(await valueOf('Exposure', 'Exposure'));
  const entries = (await history()).length;
  await page.keyboard.down('KeyQ');
  await bar().waitFor();
  assert.match((await bar().textContent()) ?? '', /Release Q to apply/);
  // A quarter of the track: 2 EV of the ±4.
  await page.mouse.move(600 + SPEED_TRACK_PX / 4, 520, { steps: 8 });
  await page.waitForTimeout(100);
  assert.equal(await focused(), 'Exposure');
  await shot('held');
  await page.keyboard.up('KeyQ');
  await bar().waitFor({ state: 'hidden' });
  const after = ev(await valueOf('Exposure', 'Exposure'));
  assert.ok(Math.abs(after - before - 2) < 0.06, `${before} → ${after}`);
  const now = await history();
  assert.equal(now.length, entries + 1);
  assert.match(now[0]!, /^Exposure/);
  // The pointer is never taken.
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);
});

test('W tapped: the gesture stays after the release; Esc puts contrast back, nothing committed', async () => {
  const before = await valueOf('Filmic', 'Contrast');
  const entries = (await history()).length;
  await page.keyboard.press('KeyW');
  await bar().waitFor();
  await page.waitForTimeout(HOLD_MS);
  assert.match((await bar().textContent()) ?? '', /Click, Enter or W to apply/);
  await page.mouse.move(450, 520, { steps: 8 });
  await page.waitForTimeout(100);
  assert.notEqual(await valueOf('Filmic', 'Contrast'), before);
  assert.equal(await focused(), 'Contrast');
  await page.keyboard.press('Escape');
  await bar().waitFor({ state: 'hidden' });
  assert.equal(await valueOf('Filmic', 'Contrast'), before);
  assert.equal((await history()).length, entries);
  // Esc was the gesture's: the developer is still open.
  assert.ok(await page.locator('canvas[data-image="edited"]').isVisible());
});

test('E tapped, the wheel scrolled, Enter: global saturation moves by steps, Shift ×10', async () => {
  const before = Number(await valueOf('Color balance', 'Global', 1));
  const entries = (await history()).length;
  await page.keyboard.press('KeyE');
  await bar().waitFor();
  assert.equal(await focused(), 'Global');
  // Two notches up: two steps of 0.01.
  await page.mouse.wheel(0, -100);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(100);
  // The bar's slider shows it too.
  const shown = await bar().locator('[data-part="thumb"]').getAttribute('aria-valuetext');
  assert.equal(Number(shown), Number((before + 0.04).toFixed(2)));
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Shift');
  await page.keyboard.press('Enter');
  await bar().waitFor({ state: 'hidden' });
  // Shift's steps land on its coarser grid, as the slider's Shift+arrows do.
  const after = Number(await valueOf('Color balance', 'Global', 1));
  assert.equal(after, Number((before + 0.04 + 0.2).toFixed(1)), `${before} → ${after}`);
  const now = await history();
  assert.equal(now.length, entries + 1);
  assert.match(now[0]!, /^Color balance/);
});

test('another bound key commits the gesture and starts its own; a click commits', async () => {
  const entries = (await history()).length;
  await page.keyboard.press('KeyS');
  await bar().waitFor();
  await page.mouse.move(520, 520, { steps: 4 });
  await page.keyboard.press('KeyD');
  await page.waitForTimeout(100);
  assert.equal(await focused(), 'Shoulder');
  await page.mouse.move(600, 520, { steps: 4 });
  await page.mouse.click(600, 520);
  await bar().waitFor({ state: 'hidden' });
  // Toe, then shoulder: entries of the same module close together may coalesce.
  const now = await history();
  assert.ok(now.length > entries, `${entries} → ${now.length}`);
  assert.match(now[0]!, /^Filmic/);
});

test('A runs the auto-tunes, as before', async () => {
  await page.keyboard.press('KeyA');
  await page.getByText('Auto-tune', { exact: true }).first().waitFor();
  assert.equal(await bar().count(), 0);
});

test('a key the recipe can’t take says why', async () => {
  // A custom light has no temperature.
  const block = page
    .locator('aside [data-instance]')
    .filter({ has: page.getByRole('heading', { name: 'Color calibration' }) });
  await block.getByLabel('Illuminant', { exact: true }).selectOption('custom');
  await page.mouse.move(600, 500);
  await page.keyboard.press('KeyR');
  await page.getByText('Speed edit can’t drive White balance').waitFor();
  assert.equal(await bar().count(), 0);
});

test('keys are edited in a dialog from the bar', async () => {
  await page.keyboard.press('KeyQ');
  await bar().waitFor();
  await bar().getByRole('button', { name: 'Speed edit keys' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await shot('keys');
  // C is the developer's (crop).
  await dialog.getByRole('button', { name: 'Add a key' }).click();
  await page.keyboard.press('KeyC');
  await dialog.getByText('C crops').waitFor();
  await page.keyboard.press('KeyG');
  await dialog.getByRole('button', { name: 'Key G: change' }).waitFor();
  await dialog.getByRole('button', { name: 'Reset to defaults' }).click();
  assert.equal(await dialog.getByRole('button', { name: 'Key G: change' }).count(), 0);
  await dialog.getByRole('button', { name: 'Done' }).click();
});
