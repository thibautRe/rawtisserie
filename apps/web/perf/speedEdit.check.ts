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
  // A context of its own, so that Settings opened beside it (/ui) shares its storage.
  page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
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
  // Named plainly; nothing else to read, and held, nothing to press (the release applies).
  assert.equal(await bar().locator('[data-part="label"]').textContent(), 'Exposure');
  assert.equal(await bar().locator('[data-speed-key]').count(), 0);
  assert.equal(
    await bar()
      .getByRole('button', { name: /^(Apply|Cancel)/ })
      .count(),
    0,
  );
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
  // Released quickly: still on, waiting for a click, Enter or the key, or its buttons.
  assert.equal(await bar().locator('[data-part="label"]').textContent(), 'Filmic › Contrast');
  await bar().getByRole('button', { name: 'Apply (Enter)' }).waitFor();
  await bar().getByRole('button', { name: 'Cancel (Esc)' }).waitFor();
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

test('F held past a click that applies it shows no focus areas; Alt+F does', async () => {
  const overlay = page.locator('[data-focus-overlay]');
  await page.keyboard.down('KeyF');
  await bar().waitFor();
  await page.mouse.move(560, 520, { steps: 4 });
  await page.mouse.click(560, 520);
  await bar().waitFor({ state: 'hidden' });
  // Still held: the key repeats, with no gesture to take it.
  for (let i = 0; i < 5; i++) await page.keyboard.down('KeyF');
  await page.keyboard.up('KeyF');
  await page.waitForTimeout(300);
  assert.equal(await overlay.count(), 0);
  await page.keyboard.press('Alt+KeyF');
  // Measured by the worker the first time.
  await overlay.waitFor({ timeout: 30_000 });
  await page.keyboard.press('Alt+KeyF');
  await overlay.waitFor({ state: 'detached' });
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

test('the panel shows each key on the slider it drives', async () => {
  const keyOn = (module: string, label: string) =>
    page.evaluate(
      ([module, label]) => {
        const block = [...document.querySelectorAll('aside [data-instance]')].find(
          (b) => b.querySelector('h2')?.textContent === module,
        );
        const slider = [...(block?.querySelectorAll('[data-scope="slider"][data-part="root"]') ?? [])].find(
          (s) => s.querySelector('[data-part="label"]')?.textContent === label,
        );
        return slider?.querySelector('[data-speed-key]')?.textContent ?? null;
      },
      [module, label] as const,
    );
  assert.equal(await keyOn('Exposure', 'Exposure'), 'Q');
  assert.equal(await keyOn('Exposure', 'Black level'), null);
  assert.equal(await keyOn('Filmic', 'Contrast'), 'W');
  assert.equal(await keyOn('Filmic', 'Dynamic range scaling'), 'F');
  // The calibration's light is custom now (above): no temperature, so no R.
  assert.equal(await keyOn('Color calibration', 'Temperature'), null);
});

test('the slider is scrolled to between its module’s header and the bar, up and down', async () => {
  const aside = page.locator('aside:has([data-instance])');
  const clear = (module: string, label: string) =>
    page.evaluate(
      ([module, label]) => {
        const block = [...document.querySelectorAll('aside [data-instance]')].find(
          (b) => b.querySelector('h2')?.textContent === module,
        )!;
        const slider = [...block.querySelectorAll('[data-scope="slider"][data-part="root"]')].find(
          (s) => s.querySelector('[data-part="label"]')?.textContent === label,
        )!;
        const r = slider.getBoundingClientRect();
        const header = block.querySelector('[data-module-header]')!.getBoundingClientRect();
        const bar = document.querySelector('[data-mode-bar="speed"]')!.getBoundingClientRect();
        return { below: r.top >= header.bottom, above: r.bottom <= bar.top };
      },
      [module, label] as const,
    );
  // Smooth scrolls take their time, more on a slow machine: what it says once settled.
  const settled = async (module: string, label: string) => {
    let last = await clear(module, label);
    for (let i = 0; i < 20 && !(last.below && last.above); i++) {
      await page.waitForTimeout(150);
      last = await clear(module, label);
    }
    return last;
  };
  // From the panel's end, up to exposure.
  await aside.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.keyboard.press('KeyQ');
  await bar().waitFor();
  await page.waitForTimeout(800);
  assert.deepEqual(await settled('Exposure', 'Exposure'), { below: true, above: true });
  await shot('scrolled-up');
  await page.keyboard.press('Escape');
  // From the top, down to filmic's dynamic range scaling.
  await aside.evaluate((el) => (el.scrollTop = 0));
  await page.keyboard.press('KeyF');
  await bar().waitFor();
  await page.waitForTimeout(800);
  assert.deepEqual(await settled('Filmic', 'Dynamic range scaling'), { below: true, above: true });
  await shot('scrolled-down');
  await page.keyboard.press('Escape');
});

test('keys are edited in Settings › Keyboard (shown on /ui): revert, conflicts, layouts', async () => {
  // Beside the developer, sharing its storage: what's set here reaches it.
  const ui = await page.context().newPage();
  await ui.setViewportSize({ width: 1400, height: 1000 });
  ui.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  await ui.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
  await ui.goto(`http://localhost:${PORT}/ui`);
  const keys = ui.locator('[data-speed-keys]');
  await keys.scrollIntoViewIfNeeded();
  const revert = keys.getByRole('button', { name: /^Revert to Q/ });
  const reset = ui.getByRole('button', { name: 'Reset to defaults' });
  assert.equal(await revert.count(), 0);
  assert.equal(await reset.isDisabled(), true);
  // Q drives vibrance instead: it can be reverted.
  await keys.getByLabel('What the key drives').first().selectOption('vibrance');
  await revert.waitFor();
  assert.equal(await reset.isDisabled(), false);
  if (shots) await ui.screenshot({ path: join(shots, 'keys.png') });
  await revert.click();
  await revert.waitFor({ state: 'detached' });
  assert.equal(await keys.getByLabel('What the key drives').first().inputValue(), 'exposure');
  // C is the developer's (crop); G is free.
  await ui.getByRole('button', { name: 'Add a key' }).click();
  await ui.keyboard.press('KeyC');
  await keys.getByText('C crops').waitFor();
  await ui.keyboard.press('KeyG');
  await keys.getByRole('button', { name: 'Key G: change' }).waitFor();
  // An added key has nothing to revert to.
  assert.equal(await keys.getByRole('button', { name: /^Revert/ }).count(), 0);
  await reset.click();
  assert.equal(await reset.isDisabled(), true);
  assert.equal(await keys.getByRole('button', { name: 'Key G: change' }).count(), 0);
  // "Detected" is offered only where the browser can tell the layout.
  const canDetect = await ui.evaluate(async () => {
    const kb = (navigator as { keyboard?: { getLayoutMap?: () => Promise<unknown> } }).keyboard;
    return !!(await kb?.getLayoutMap?.().catch(() => null));
  });
  const options = await ui.getByLabel('Keyboard layout').locator('option').allTextContents();
  assert.equal(options.includes('Detected'), canDetect);

  // Switched off (here, in another tab): the developer shows no keys and takes none.
  const toggle = ui.getByRole('checkbox', { name: 'Speed edit' });
  assert.equal(await toggle.isChecked(), true);
  await toggle.click({ force: true });
  await keys.waitFor({ state: 'detached' });
  await page.locator('aside [data-speed-key]').first().waitFor({ state: 'detached' });
  const entries = (await history()).length;
  await page.mouse.move(600, 500);
  await page.keyboard.down('KeyQ');
  await page.mouse.move(700, 500, { steps: 4 });
  await page.keyboard.up('KeyQ');
  await page.waitForTimeout(300);
  assert.equal(await bar().count(), 0);
  assert.equal((await history()).length, entries);
  await toggle.click({ force: true });
  await keys.waitFor();
  await page.locator('aside [data-speed-key]').first().waitFor();
  await ui.close();
});
