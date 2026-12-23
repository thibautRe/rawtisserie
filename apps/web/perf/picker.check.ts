/**
 * The colour picker (roadmap 2.7) in a real browser, on the production build of the
 * public `/develop` page: the pixel under the pointer in the status bar, the scopes and
 * the graphs of the tone curve and colour balance, and samples pinned with the pipette;
 * and picking from the image: a mask's ranges, colour calibration's neutral area.
 *
 *   npm run test:picker -w @rawtisserie/web
 *
 * Tests share one page, in order. PERF_RAW picks the file (default: the golden Sony ARW,
 * see scripts/fetch-golden-raws.sh); PICKER_SHOT=file.png saves the readout's screenshot.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const PORT = 4182;

let server: PreviewServer;
let browser: Browser;
let page: Page;
/** The image on screen. */
let image: { x: number; y: number; width: number; height: number };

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
  // The largest canvas: the image (the others are the scope and the zoomed region).
  const boxes = await page.locator('canvas').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }),
  );
  image = boxes.sort((a, b) => b.width * b.height - a.width * a.height)[0]!;
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const at = (u: number, v: number) => [image.x + image.width * u, image.y + image.height * v] as const;
const readout = () => page.locator('[data-pixel-readout]');

test('the pixel under the pointer shows in the status bar, and goes when it leaves', async () => {
  await page.mouse.move(...at(0.5, 0.5), { steps: 3 });
  await readout().waitFor();
  const first = await readout().innerText();
  assert.match(first, /RGB\s+\d+\s+\d+\s+\d+/);
  assert.match(first, /L \d+\s+C \d+\s+h \d+°/);
  assert.match(first, /[+−]?\d+\.\d EV/);
  if (process.env.PICKER_SHOT) await page.locator('[data-pixel-readout]').screenshot({ path: process.env.PICKER_SHOT });
  await page.mouse.move(...at(0.8, 0.15), { steps: 3 });
  await page.waitForFunction((before) => document.querySelector('[data-pixel-readout]')?.textContent !== before, first);
  await page.mouse.move(5, 5);
  await readout().waitFor({ state: 'detached' });
});

test("the readout's values keep their width whatever their digits", async () => {
  const widths = () =>
    readout().evaluate((el) => [...el.querySelectorAll('p')].map((p) => Math.round(p.getBoundingClientRect().width)));
  // A dark corner and a bright sky: values from 1 to 3 digits, EV either side of 0.
  const seen = new Set<string>();
  for (const [u, v] of [
    [0.05, 0.95],
    [0.5, 0.05],
    [0.6, 0.6],
  ] as const) {
    await page.mouse.move(...at(u, v), { steps: 2 });
    await page.waitForTimeout(250);
    seen.add(JSON.stringify(await widths()));
  }
  assert.equal(seen.size, 1, [...seen].join(' vs '));
});

test('zoomed in to 100 % and back to fit, the picker reads the whole image again', async () => {
  // A double click (or a middle one): 100 % on a point, again for fit.
  await page.mouse.dblclick(...at(0.5, 0.5));
  const zoom = page.locator('button[title^="Zoom"]');
  await page.waitForFunction(() => document.querySelector('button[title^="Zoom"]')?.textContent?.includes('%'));
  await page.waitForTimeout(2500);
  await page.mouse.click(...at(0.5, 0.5), { button: 'middle' });
  await page.waitForFunction(() => document.querySelector('button[title^="Zoom"]')?.textContent?.includes('Fit'));
  assert.match(await zoom.innerText(), /Fit/);
  await page.mouse.move(5, 5);
  await readout().waitFor({ state: 'detached' });
  // Far from where the 100 % view was.
  await page.mouse.move(...at(0.08, 0.9), { steps: 2 });
  await readout().waitFor({ timeout: 10_000 });
});

test('the scopes mark it: waveform, parade and vectorscope', async () => {
  for (const mode of ['Waveform', 'RGB parade', 'Vectorscope']) {
    await page.getByRole('button', { name: mode }).click();
    await page.mouse.move(...at(0.3, 0.6), { steps: 3 });
    await page.locator('[data-scope-marker]').waitFor();
  }
  await page.mouse.move(5, 5);
  await page.locator('[data-scope-marker]').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Waveform' }).click();
});

test('the tone curve and colour balance mark what they read there', async () => {
  await page.locator('[aria-label="Enable Tones"]').first().click({ force: true });
  await page.getByRole('tab', { name: 'Settings' }).first().click();
  await page.mouse.move(...at(0.5, 0.5), { steps: 3 });
  await page.locator('[data-curve-marks]').first().waitFor();
  await page.locator('[data-range-mark]').first().waitFor();
});

test('the pipette pins samples (I), a click on one removes it, Esc stops', async () => {
  const pipette = page.getByRole('button', { name: 'Pin samples' });
  await page.mouse.move(...at(0.5, 0.5));
  await page.keyboard.press('i');
  assert.equal(await pipette.getAttribute('aria-pressed'), 'true');
  if (process.env.PICKER_SHOT)
    await pipette.screenshot({ path: process.env.PICKER_SHOT.replace(/\.png$/, '-pipette.png') });
  await page.mouse.click(...at(0.25, 0.4));
  await page.mouse.click(...at(0.7, 0.7));
  await page.locator('[data-pinned-sample="2"]').waitFor();
  if (process.env.PICKER_SHOT)
    await page
      .locator('[data-pinned-samples]')
      .screenshot({ path: process.env.PICKER_SHOT.replace(/\.png$/, '-pins.png') });
  // One per row, their values in columns.
  const lefts = await page
    .locator('[data-pinned-sample] > p:nth-of-type(2)')
    .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
  assert.equal(new Set(lefts).size, 1, `LCh columns at ${lefts}`);
  // Its hex code, to the clipboard.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copy = page.locator('[data-pinned-sample="1"]').getByRole('button', { name: /^Copy #/ });
  const hex = (await copy.getAttribute('aria-label'))!.slice('Copy '.length);
  assert.match(hex, /^#[0-9a-f]{6}$/);
  await copy.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), hex);
  // Values for both, the image not moved by the row showing.
  for (const text of await page.locator('[data-pinned-sample]').allInnerTexts()) assert.match(text, /RGB\s+\d+/);
  const centre = await page
    .locator('[data-pin="1"] > div')
    .first()
    .evaluate((e) => {
      const r = e.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    });
  const [x, y] = at(0.25, 0.4);
  assert.ok(Math.abs(centre[0]! - x) <= 1.5 && Math.abs(centre[1]! - y) <= 1.5, `pin at ${centre}, clicked ${[x, y]}`);
  // A click on pin 1 removes it (the pins are zero-size anchors: attached, not visible).
  await page.mouse.click(...at(0.25, 0.4));
  await page.waitForFunction(() => document.querySelectorAll('[data-pin]').length === 1);
  await page.keyboard.press('Escape');
  assert.equal(await pipette.getAttribute('aria-pressed'), 'false');
  // Without the pipette, a click pins nothing.
  await page.mouse.click(...at(0.4, 0.4));
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-pin]').count(), 1);
  await page.getByRole('button', { name: 'Clear samples' }).click();
  await page.locator('[data-pinned-samples]').waitFor({ state: 'detached' });
});

test('zoomed in to 100 %, the pipette pins too, and a drag pans rather than pins', async () => {
  await page.mouse.click(...at(0.5, 0.5), { button: 'middle' });
  await page.waitForFunction(() => document.querySelector('button[title^="Zoom"]')?.textContent?.includes('%'));
  await page.waitForTimeout(1500);
  await page.keyboard.press('i');
  await page.mouse.click(...at(0.45, 0.45));
  await page.locator('[data-pinned-sample="1"]').waitFor();
  // "—" until the 100 % render it reads is in.
  await page.waitForFunction(() =>
    /RGB\s+\d+/.test(document.querySelector('[data-pinned-sample="1"]')?.textContent ?? ''),
  );
  // A drag pans.
  await page.mouse.move(...at(0.6, 0.6));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.5), { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-pin]').count(), 1);
  // Clearing the samples turns the pipette off.
  await page.getByRole('button', { name: 'Clear samples' }).click();
  assert.equal(await page.getByRole('button', { name: 'Pin samples' }).getAttribute('aria-pressed'), 'false');
  await page.mouse.click(...at(0.5, 0.5), { button: 'middle' });
  await page.waitForFunction(() => document.querySelector('button[title^="Zoom"]')?.textContent?.includes('Fit'));
});

/** Wait for a history entry labelled `label` (the history is opened once). */
async function entry(label: string) {
  const history = page.getByRole('button', { name: 'History', exact: true });
  if ((await history.getAttribute('aria-expanded')) !== 'true') await history.click();
  await page.getByText(label, { exact: true }).first().waitFor({ timeout: 20_000 });
}

test("a mask's range is picked from the image: a click, Shift and a drag to widen it", async () => {
  await page
    .locator('[data-scope="switch"][data-part="root"]')
    .filter({ has: page.locator('input[aria-label="Exposure mask"]') })
    .locator('[data-part="control"]')
    .click();
  await page.getByRole('button', { name: 'Hide the mask settings' }).waitFor();
  // A luminance part, then picked.
  await page.getByRole('button', { name: 'Add a part' }).first().click();
  await page.getByRole('menuitem', { name: 'Luminance', exact: true }).click();
  await entry('Exposure: mask luminance added');
  const pick = page.getByRole('button', { name: 'Pick the luminance from the image' });
  await pick.click();
  assert.equal(await pick.getAttribute('aria-pressed'), 'true');
  await page.getByText(/Click or drag to pick the luminance/).waitFor();
  await page.mouse.click(...at(0.5, 0.5));
  await entry('Exposure: mask luminance picked from the image');
  if (process.env.PICKER_SHOT) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: process.env.PICKER_SHOT.replace(/\.png$/, '-mask-pick.png') });
  }
  assert.equal(await page.locator('[data-mask-part="luminance"]').count(), 1);
  const range = async () =>
    (await page
      .getByRole('slider', { name: /^Luminance: / })
      .evaluateAll((els) => els.map((e) => Number(e.getAttribute('aria-valuenow'))))) as number[];
  const picked = await range();
  // Where it applies shows over the image.
  assert.equal(
    await page.getByRole('button', { name: 'Show where the luminance range applies' }).getAttribute('aria-pressed'),
    'true',
  );
  // Shift and a drag over a dark corner: the range takes it in too.
  await page.keyboard.down('Shift');
  await page.mouse.move(...at(0.02, 0.85));
  await page.mouse.down();
  await page.mouse.move(...at(0.15, 0.98), { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await entry('Exposure: mask luminance widened from the image');
  const widened = await range();
  assert.ok(widened[0]! <= picked[0]! && widened[3]! >= picked[3]!, `${picked} → ${widened}`);
  assert.ok(widened[3]! - widened[0]! > picked[3]! - picked[0]!, `${picked} → ${widened}`);
  // Another range part: picking it moves the pick there.
  const modeBar = page.locator('[data-mode-bar="pick"]');
  await page.getByRole('button', { name: 'Add a part' }).first().click();
  await page.getByRole('menuitem', { name: 'Saturation', exact: true }).click();
  const pickSaturation = page.getByRole('button', { name: 'Pick the saturation from the image' });
  assert.equal(await pickSaturation.getAttribute('aria-pressed'), 'false');
  await pickSaturation.click();
  await page.locator('[aria-label="Pick the luminance from the image"][aria-pressed="false"]').waitFor();
  await modeBar.waitFor();
  await page.getByText(/Click or drag to pick the saturation/).waitFor();
  // The pins' pipette takes the clicks over; Esc stops either.
  await page.keyboard.press('i');
  // Leaving the other mode is an effect of entering this one: a render later.
  await page.locator('[aria-label="Pick the saturation from the image"][aria-pressed="false"]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button', { name: 'Pin samples' }).getAttribute('aria-pressed'), 'false');
  await pickSaturation.click();
  await page.keyboard.press('Escape');
  await modeBar.waitFor({ state: 'detached' });
  // The bar's Done stops it, and so does folding the mask's settings away.
  await pickSaturation.click();
  await modeBar.getByRole('button', { name: 'Done' }).click();
  await modeBar.waitFor({ state: 'detached' });
  await pickSaturation.click();
  await modeBar.waitFor();
  await page.getByRole('button', { name: 'Hide the mask settings' }).click();
  await modeBar.waitFor({ state: 'detached' });
});

test("colour calibration's light is picked from an area that should be neutral", async () => {
  const pick = page.getByRole('button', { name: 'Pick a neutral area' });
  await pick.click();
  assert.equal(await pick.getAttribute('aria-pressed'), 'true');
  if (process.env.PICKER_SHOT)
    await pick.locator('xpath=../..').screenshot({ path: process.env.PICKER_SHOT.replace(/\.png$/, '-neutral.png') });
  await page.mouse.move(...at(0.4, 0.4));
  await page.mouse.down();
  await page.mouse.move(...at(0.45, 0.45), { steps: 4 });
  await page.mouse.up();
  await entry('Color calibration: illuminant picked from the image');
  // One area is the answer: the tool goes off.
  assert.equal(await pick.getAttribute('aria-pressed'), 'false');
});

test('colour primaries: a colour is picked, edited and removed; one is added in a gap', async () => {
  // Folded (off, unchanged): opened first. The pick switches it on.
  const header = page.locator('button[aria-expanded]').filter({ hasText: /^Color primaries/ });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  const section = page
    .locator('div')
    .filter({ has: page.getByRole('heading', { name: 'Color primaries', exact: true }) })
    .filter({ has: page.locator('[data-scope="slider"]') })
    .last();
  const swatches = section.getByRole('radiogroup', { name: 'Control colors' }).getByRole('radio');
  assert.equal(await swatches.count(), 6);
  const pick = page.getByRole('button', { name: 'Pick a color from the image' });
  await pick.click();
  assert.equal(await pick.getAttribute('aria-pressed'), 'true');
  await page.getByText(/Click or drag over a color to add it/).waitFor();
  await page.mouse.move(...at(0.5, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.53, 0.53), { steps: 4 });
  await page.mouse.up();
  await entry('Color primaries: color picked from the image');
  assert.equal(await pick.getAttribute('aria-pressed'), 'false');
  // The new colour is shown, with its sliders.
  assert.equal(await swatches.count(), 7);
  const picked = swatches.and(page.locator('[aria-checked="true"]'));
  const pickedName = (await picked.getAttribute('aria-label'))!;
  if (process.env.PICKER_SHOT)
    await pick.locator('xpath=../..').screenshot({ path: process.env.PICKER_SHOT.replace(/\.png$/, '-color.png') });
  // Its sliders edit it, not another.
  const saturation = section.getByRole('slider', { name: /^Saturation/ });
  await saturation.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  const raised = Number(await saturation.getAttribute('aria-valuenow'));
  assert.ok(raised > 0, `${raised}`);
  await section.getByRole('radio', { name: /^Red/ }).click();
  assert.equal(Number(await saturation.getAttribute('aria-valuenow')), 0);
  await section.getByRole('radio', { name: pickedName }).click();
  assert.equal(Number(await saturation.getAttribute('aria-valuenow')), raised);
  // Removing it leaves the six; the remove button stays (no layout jump).
  const remove = section.getByRole('button', { name: 'Remove this color' });
  await remove.click();
  assert.equal(await swatches.count(), 6);
  assert.ok(await remove.isVisible());
  // + adds one in the widest gap; any colour can go, Red included.
  await section.getByRole('button', { name: 'Add a color' }).click();
  assert.equal(await swatches.count(), 7);
  await section.getByRole('radio', { name: /^Red/ }).click();
  await remove.click();
  assert.equal(await swatches.count(), 6);
  assert.equal(await section.getByRole('radio', { name: /^Red/ }).count(), 0);
});

/**
 * Whether `b` shows a `display-p3` canvas as P3: the same colour as CSS's P3 colour.
 * Chromium on Linux without a GPU (CI) doesn't: its P3 canvases show as sRGB ones.
 */
async function managesP3Canvases(b: Browser) {
  const p = await b.newPage();
  await p.setContent(
    `<div style="width:20px;height:20px;background:color(display-p3 0.9 0.235 0.157)"></div><canvas width=20 height=20></canvas>`,
  );
  await p.evaluate(() => {
    const data = new ImageData(20, 20, { colorSpace: 'display-p3' });
    for (let i = 0; i < data.data.length; i += 4) data.data.set([230, 60, 40, 255], i);
    document.querySelector('canvas')!.getContext('2d', { colorSpace: 'display-p3' })!.putImageData(data, 0, 0);
  });
  const [css, canvas] = await Promise.all(
    ['div', 'canvas'].map(async (sel) => {
      const png = await p.locator(sel).screenshot();
      return p.evaluate(async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return Array.from(ctx.getImageData(5, 5, 1, 1).data.slice(0, 3));
      }, png.toString('base64'));
    }),
  );
  await p.close();
  return css!.every((v, c) => Math.abs(v - canvas![c]!) <= 2);
}

test('on a Display P3 screen the image is rendered for P3 and looks the same; the picker reads sRGB', async (t) => {
  /**
   * A fresh page on the photo, on a P3 screen: the image's screenshot, readouts. With
   * `srgb`, the page is told the screen isn't wide-gamut, so it renders sRGB: the
   * reference, through the same display (screenshots are in the display's space on
   * Linux, sRGB on macOS).
   */
  const open = async (b: Browser, srgb: boolean) => {
    const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
    if (srgb)
      await p.addInitScript(() => {
        const real = window.matchMedia.bind(window);
        window.matchMedia = (query: string) => real(query.includes('color-gamut') ? 'not all' : query);
      });
    p.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
    await p.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
    await p.goto(`http://localhost:${PORT}/develop`);
    await p.locator('input[type="file"]').setInputFiles(raw);
    const canvas = p.locator('canvas[data-image="edited"]');
    await canvas.waitFor({ timeout: 120_000 });
    await p.waitForTimeout(2500);
    const box = (await canvas.boundingBox())!;
    const shot = await p.screenshot({ clip: box });
    const readouts: string[] = [];
    for (const [u, v] of [
      [0.3, 0.6],
      [0.5, 0.5],
      [0.7, 0.2],
    ] as const) {
      await p.mouse.move(box.x + box.width * u, box.y + box.height * v, { steps: 2 });
      await p.waitForTimeout(300);
      readouts.push(await p.locator('[data-pixel-readout]').innerText());
    }
    const gamut = await p.evaluate(() => matchMedia('(color-gamut: p3)').matches);
    await p.close();
    return { shot, readouts, gamut };
  };
  const p3Browser = await chromium.launch({ channel: 'chromium', args: ['--force-color-profile=display-p3-d65'] });
  try {
    const [srgb, p3] = [await open(p3Browser, true), await open(p3Browser, false)];
    assert.ok(!srgb.gamut && p3.gamut);
    // The P3 render, shown as P3, looks as the sRGB one does (inside sRGB's gamut).
    // Shown as sRGB (its tag lost) it looks duller. Only where P3 canvases are shown as P3.
    const managed = await managesP3Canvases(p3Browser);
    if (!managed) t.diagnostic('P3 canvases show as sRGB here: the renders are not compared');
    const mean = !managed
      ? 0
      : await page.evaluate(
          async ([x, y]) => {
            const decode = async (png: string) => {
              const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
              const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
              ctx.drawImage(bitmap, 0, 0);
              return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
            };
            const [a, b] = [await decode(x), await decode(y)];
            let sum = 0;
            for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) sum += Math.abs(a[i + c]! - b[i + c]!);
            return a.length === b.length ? sum / ((a.length / 4) * 3) : Infinity;
          },
          [srgb.shot.toString('base64'), p3.shot.toString('base64')] as const,
        );
    // 0.3 levels on the golden ARW; shown as sRGB (its tag lost), 1.1.
    assert.ok(mean < 0.6, `mean difference ${mean.toFixed(2)} levels`);
    // The readout's values are sRGB's on both.
    const rgb = (s: string) =>
      s
        .match(/RGB\s+(\d+)\s+(\d+)\s+(\d+)/)!
        .slice(1)
        .map(Number);
    srgb.readouts.forEach((s, i) => {
      const [x, y] = [rgb(s), rgb(p3.readouts[i]!)];
      assert.ok(
        x.every((v, c) => Math.abs(v - y[c]!) <= 2),
        `${s} vs ${p3.readouts[i]}`,
      );
    });
  } finally {
    await p3Browser.close();
  }
});

test('the status bar chooses P3 or sRGB; P3 is disabled where it is not available', async () => {
  const p3Browser = await chromium.launch({ channel: 'chromium', args: ['--force-color-profile=display-p3-d65'] });
  /** The photo open, on a P3 screen unless `srgb`; the edited image's canvas. */
  const open = async (srgb: boolean) => {
    const p = await p3Browser.newPage({ viewport: { width: 1600, height: 1000 } });
    if (srgb)
      await p.addInitScript(() => {
        const real = window.matchMedia.bind(window);
        window.matchMedia = (query: string) => real(query.includes('color-gamut') ? 'not all' : query);
      });
    p.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
    await p.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
    await p.goto(`http://localhost:${PORT}/develop`);
    await p.locator('input[type="file"]').setInputFiles(raw);
    const canvas = p.locator('canvas[data-image="edited"]');
    await canvas.waitFor({ timeout: 120_000 });
    await p.waitForTimeout(2500);
    return { p, canvas };
  };
  const shot = async (p: Page, canvas: ReturnType<Page['locator']>) => {
    await p.mouse.move(5, 5);
    await p.waitForTimeout(300);
    return p.screenshot({ clip: (await canvas.boundingBox())! });
  };
  try {
    const reference = await open(true);
    const button = reference.p.getByRole('button', { name: /^Colour space/ });
    assert.equal(await button.getAttribute('data-display-space'), 'srgb');
    await button.click();
    const unavailable = reference.p.getByRole('menuitemradio', { name: /Display P3/ });
    assert.equal(await unavailable.getAttribute('data-disabled'), '');
    await reference.p.getByText('Browser or screen not supported').waitFor();
    await reference.p.keyboard.press('Escape');
    const want = await shot(reference.p, reference.canvas);

    const { p, canvas } = await open(false);
    const before = await meanDifference(p, await shot(p, canvas), want);
    const choose = p.getByRole('button', { name: /^Colour space/ });
    assert.equal(await choose.getAttribute('data-display-space'), 'displayP3');
    await choose.click();
    await p.getByRole('menuitemradio', { name: 'sRGB' }).click();
    await p.locator('[data-display-space="srgb"]').waitFor();
    await p.waitForTimeout(1500);
    // Rendered again for sRGB: as on an sRGB screen (0.0001 levels apart on the golden ARW,
    // against 0.3 for the P3 render, shown as P3; 1.1 where P3 canvases show as sRGB).
    const after = await meanDifference(p, await shot(p, canvas), want);
    assert.ok(before > 0.1, `the P3 render is ${before.toFixed(2)} levels from the sRGB one`);
    assert.ok(after < 0.05, `${after.toFixed(2)} levels from the sRGB render`);
    // Kept on the device: a new page starts in sRGB.
    await p.reload();
    await p.locator('input[type="file"]').setInputFiles(raw);
    await p.locator('[data-display-space="srgb"]').waitFor({ timeout: 120_000 });
  } finally {
    await p3Browser.close();
  }
});

test('the render time’s panel switches the GPU off and on, kept on the device', async () => {
  const p = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  try {
    p.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
    await p.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
    const open = async () => {
      await p.goto(`http://localhost:${PORT}/develop`);
      await p.locator('input[type="file"]').setInputFiles(raw);
    };
    const engine = (name: string) => p.locator(`button${name}`).waitFor({ timeout: 120_000 });
    await open();
    await engine('[data-engine="gpu"]');
    await p.locator('button[data-engine]').click();
    const gpuSwitch = p.getByRole('checkbox', { name: /graphics card/ });
    assert.equal(await gpuSwitch.isChecked(), true);
    // Rendered again at once, without the GPU.
    await p.getByText('Use the graphics card').click();
    await engine('[data-engine]:not([data-engine="gpu"])');
    assert.equal(await gpuSwitch.isChecked(), false);
    assert.match(await p.locator('[data-timings]').innerText(), /gpu switched off/);
    await open();
    await engine('[data-engine]:not([data-engine="gpu"])');
    await p.locator('button[data-engine]').click();
    await p.getByText('Use the graphics card').click();
    await engine('[data-engine="gpu"]');
    if (process.env.UI_SHOTS) await p.screenshot({ path: `${process.env.UI_SHOTS}/gpu-switch.png` });
  } finally {
    await p.close();
  }
});

/** The mean difference between two screenshots, in levels per channel. */
function meanDifference(p: Page, x: Buffer, y: Buffer): Promise<number> {
  return p.evaluate(
    async ([x, y]) => {
      const decode = async (png: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [a, b] = [await decode(x), await decode(y)];
      let sum = 0;
      for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) sum += Math.abs(a[i + c]! - b[i + c]!);
      return a.length === b.length ? sum / ((a.length / 4) * 3) : Infinity;
    },
    [x.toString('base64'), y.toString('base64')] as const,
  );
}
