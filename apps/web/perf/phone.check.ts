/**
 * The developer on a phone (roadmap 10.2), in a real browser, on the production build of
 * the public `/develop` page: the image above the controls, the scopes and the history in
 * their place from the header, the status bar's toggles in a menu, and the image beside
 * the controls once the phone is turned, without anything mounted again; and the app
 * installable on a home screen.
 *
 *   npm run test:phone -w @rawtisserie/web
 *
 * Tests share one page, in order. PERF_RAW picks the file (default: the golden Sony ARW,
 * see scripts/fetch-golden-raws.sh); PHONE_SHOTS=dir saves screenshots of each layout.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const shots = process.env.PHONE_SHOTS;
const PORT = 4186;
const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };

let server: PreviewServer;
let browser: Browser;
let page: Page;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  if (shots) mkdirSync(shots, { recursive: true });
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({ channel: 'chromium' });
  page = await browser.newPage({ viewport: PORTRAIT, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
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

const shot = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
const header = () => page.locator('[data-developer-header]');
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const modules = () => page.locator('aside').filter({ hasText: 'Exposure' });

test('portrait: the image above the controls, the status bar at the bottom', async () => {
  assert.equal(await overflow(), 0, 'the developer is wider than the phone');
  const image = await box('canvas[data-image="edited"]');
  const panel = (await modules().boundingBox())!;
  assert.ok(image.y + image.height <= panel.y + 1, 'the image is not above the controls');
  // The image's place is up to half the screen, as high as the image (a landscape photo):
  // the controls get the rest.
  const area = await box('[data-image-area]');
  assert.ok(area.height <= PORTRAIT.height / 2 + 1, `the image's place is ${area.height} px high`);
  // (With the margin the developer keeps around it, `assessmentLayout`'s.)
  const MARGIN = 2 * 16;
  assert.ok(Math.abs(area.height - image.height - MARGIN) <= 2, `image ${image.height} px high in ${area.height} px`);
  assert.ok(Math.abs(area.width - image.width - MARGIN) <= 2, `image ${image.width} px wide in ${area.width} px`);
  assert.ok(panel.height > area.height, 'the controls have less room than the image');
  const status = await box('[data-status-bar]');
  assert.ok(Math.abs(status.y + status.height - PORTRAIT.height) <= 1, 'the status bar is not at the bottom');
  assert.ok(status.y >= panel.y + panel.height - 1, 'the status bar is not below the controls');
  // No film roll, no zen, no app menu's place taken by labels: the header fits.
  assert.equal(await page.getByRole('button', { name: /distraction-free/i }).count(), 0);
  await shot('portrait');
});

test('portrait: the scopes and the history in the controls’ place, from the header', async () => {
  await header().getByRole('button', { name: 'Scopes' }).tap();
  const scope = page.locator('[data-scope-view]');
  await scope.waitFor();
  assert.ok(!(await modules().isVisible()), 'the controls are still shown with the scopes');
  const s = (await scope.boundingBox())!;
  assert.ok(s.x + s.width <= PORTRAIT.width && s.y + s.height <= (await box('[data-status-bar]')).y + 1);
  // Drawn (a bitmap renderer's canvas can't be read back): an empty scope, its grid on
  // black, compresses to a few kB.
  for (let i = 0; ; i++) {
    if ((await scope.screenshot()).length > 20_000) break;
    assert.ok(i < 50, 'the scope was never drawn');
    await page.waitForTimeout(200);
  }
  await shot('scopes');
  // Again: the controls back.
  await header().getByRole('button', { name: 'Scopes' }).tap();
  await modules().waitFor();

  await header().getByRole('button', { name: 'History' }).tap();
  await page.locator('button[title="Hide history"]').waitFor();
  assert.ok(!(await modules().isVisible()), 'the controls are still shown with the history');
  await shot('history');
  // Folding it shows the controls again.
  await page.locator('button[title="Hide history"]').tap();
  await modules().waitFor();
});

test('portrait: the view toggles are in a menu', async () => {
  await page.getByRole('button', { name: 'View options' }).tap();
  const clipping = page.getByRole('menuitemcheckbox', { name: 'Clipping', exact: true });
  await clipping.waitFor();
  await clipping.tap();
  await page.waitForFunction(() => document.querySelector('[role="menuitemcheckbox"][aria-checked="true"]'));
  await clipping.tap();
  await page.keyboard.press('Escape');
});

test('landscape: the image beside the controls, nothing mounted again', async () => {
  await page.evaluate(() => {
    (window as unknown as { edited: Element }).edited = document.querySelector('canvas[data-image="edited"]')!;
  });
  await page.setViewportSize(LANDSCAPE);
  await page.waitForTimeout(500);
  assert.equal(await overflow(), 0, 'the developer is wider than the phone');
  assert.ok(
    await page.evaluate(
      () => (window as unknown as { edited: Element }).edited === document.querySelector('canvas[data-image="edited"]'),
    ),
    'the canvas was mounted again',
  );
  const image = await box('[data-image-area]');
  const panel = (await modules().boundingBox())!;
  assert.ok(image.x + image.width <= panel.x + 1, 'the image is not beside the controls');
  assert.ok(image.width <= LANDSCAPE.width / 2 + 1, `the image's place is ${image.width} px wide`);
  const status = await box('[data-status-bar]');
  assert.ok(status.x >= panel.x - 1 && Math.abs(status.y + status.height - LANDSCAPE.height) <= 1);
  await shot('landscape');
  await page.setViewportSize(PORTRAIT);
});

test('installable on a home screen, opening without the browser’s bars (roadmap 10.3)', async () => {
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // Playwright's contexts are incognito, where nothing installs: everything else must pass.
  assert.deepEqual(
    installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito'),
    [],
  );
  const { url } = await cdp.send('Page.getAppManifest');
  const manifest = await (await page.request.get(url)).json();
  assert.equal(manifest.display, 'standalone');
  // Its files are under /assets/, the only folder the server serves as files.
  for (const icon of manifest.icons as { src: string }[]) assert.match(icon.src, /^\/assets\//);
  assert.match(new URL(url).pathname, /^\/assets\//);
});
