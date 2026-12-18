/**
 * The developer's frames shown through WebGL (`develop/presentCanvas.ts`, Firefox's way
 * to P3), forced on in Chromium: in sRGB it must show what handing the bitmaps over
 * shows, the right way up, every frame, on the edited and the compared image.
 *
 *   npm run test:present -w @rawtisserie/web
 *
 * PERF_RAW picks the file (default: the golden Sony ARW, see scripts/fetch-golden-raws.sh).
 * That P3 shows in Firefox can't be read back: it was checked by eye (Firefox 162).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import sharp from 'sharp';
import { type PreviewServer, build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const PORT = 4189;

let server: PreviewServer;
let browser: Browser;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({ channel: 'chromium' });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** The developer on the RAW, in sRGB, with frames presented through WebGL or not. */
async function open(webgl: boolean): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.addInitScript((webgl) => {
    localStorage.setItem('developer.assessment', '0');
    localStorage.setItem('developer.displaySpace', 'srgb');
    if (webgl) localStorage.setItem('developer.presentWithWebgl', '1');
  }, webgl);
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  await page.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
  await page.goto(`http://localhost:${PORT}/develop`);
  await page.locator('input[type="file"]').setInputFiles(raw);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  await settled(page, 'edited');
  return page;
}

/** Waits until a canvas shows a frame and has stopped changing (no draft, no render left). */
async function settled(page: Page, image: string) {
  let last = '';
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(500);
    const now = await pixels(page, image).catch(() => '');
    if (now && now === last) return;
    last = now;
  }
  assert.fail(`the ${image} image never settled`);
}

/** A canvas's pixels on screen (RGB). */
async function shown(page: Page, image: string) {
  const png = await page.locator(`canvas[data-image="${image}"]`).screenshot();
  return sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}

/** A digest of what a canvas shows, to see when it stops changing. */
async function pixels(page: Page, image: string): Promise<string> {
  const { data, info } = await shown(page, image);
  return `${info.width}x${info.height} ${createHash('sha256').update(data).digest('hex')}`;
}

/**
 * Requires two pages to show the same image: the same size, and values a level apart
 * at most in a few places (two renders of one recipe on separate pages already differ
 * that much). A flipped, shifted, stale or converted frame is off almost everywhere.
 */
async function same(image: string) {
  const [a, b] = [await shown(usual, image), await shown(webgl, image)];
  assert.deepEqual([b.info.width, b.info.height], [a.info.width, a.info.height]);
  let off = 0;
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i]! - b.data[i]!);
    if (d) off++;
    worst = Math.max(worst, d);
  }
  assert.ok(worst <= 1 && off < a.data.length / 1000, `${image}: ${off} values off, by ${worst} at most`);
}

const presenter = (page: Page, image: string) =>
  page.locator(`canvas[data-image="${image}"]`).evaluate((c) => (c as HTMLCanvasElement).dataset.presenter ?? null);

let usual: Page;
let webgl: Page;

test('through WebGL, the edited image shows as handed over', async () => {
  usual = await open(false);
  webgl = await open(true);
  assert.equal(await presenter(usual, 'edited'), null);
  assert.equal(await presenter(webgl, 'edited'), 'webgl');
  // Its second frame already (the auto-tuned recipe, after the default one).
  await same('edited');
});

test('and every frame after, as the recipe changes', async () => {
  for (const page of [usual, webgl]) {
    const exposure = page
      .locator('[data-scope="slider"][data-part="root"]')
      .filter({ hasText: /^Exposure/ })
      .first();
    await exposure.scrollIntoViewIfNeeded();
    await exposure.locator('button').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('1');
    await page.keyboard.press('Enter');
    await page.mouse.move(5, 500);
    await settled(page, 'edited');
  }
  await same('edited');
});

test('so does the compared image', async () => {
  for (const page of [usual, webgl]) {
    await page.mouse.move(5, 500);
    await page.keyboard.press('y');
    await page.waitForFunction(() => {
      const c = document.querySelector<HTMLCanvasElement>('canvas[data-image="compared"]');
      return !!c && c.width > 1;
    });
    await settled(page, 'compared');
  }
  assert.equal(await presenter(webgl, 'compared'), 'webgl');
  await same('compared');
});

test('P3 is offered where frames go through WebGL', async () => {
  for (const [page, offered] of [
    [usual, false],
    [webgl, true],
  ] as const) {
    await page.locator('[aria-label^="Colour space"]').click();
    const p3 = page.getByRole('menuitemradio', { name: /Display P3/ });
    assert.equal(await p3.isDisabled(), !offered);
    await page.keyboard.press('Escape');
  }
});
