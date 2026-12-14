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
/** An item of the header's menu, on a phone the only place of what it does but Back. */
async function fromMenu(name: string) {
  await header().getByRole('button', { name: 'Developer menu' }).tap();
  const item = page.getByRole('menuitem', { name, exact: true });
  await item.waitFor();
  await item.tap();
  await item.waitFor({ state: 'hidden' });
}
/** Closes the scopes or the history, back to the controls. */
async function closePanel(name: 'scopes' | 'history') {
  await page.getByRole('button', { name: `Close ${name}` }).tap();
  await modules().waitFor();
}
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
// (The history's place has entries named after modules: the one with sliders.)
const modules = () => page.locator('aside').filter({ has: page.locator('[data-scope="slider"]') });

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
  // No zen. The header has the app's menu (here, no library to go back to), undo and redo
  // (no keyboard for their shortcuts), and its own menu.
  assert.equal(await page.getByRole('button', { name: /distraction-free/i }).count(), 0);
  assert.deepEqual(
    await header()
      .getByRole('button')
      .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))),
    ['RAWtisserie menu', 'Undo', 'Redo', 'Developer menu'],
  );
  await shot('portrait');
});

test('portrait: the scopes and the history in the controls’ place, from the header', async () => {
  await fromMenu('Scopes');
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
  // Its close button: the controls back. Nothing folds there.
  assert.equal(await page.locator('button[title="Hide scopes"]').count(), 0);
  await closePanel('scopes');

  await fromMenu('History');
  await page.getByRole('button', { name: 'Close history' }).waitFor();
  assert.ok(!(await modules().isVisible()), 'the controls are still shown with the history');
  await shot('history');
  await closePanel('history');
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

/** A finger's path, through the browser's input pipeline: scrolls happen as on a phone. */
async function swipe(points: [number, number][], during?: { at: number; run: () => Promise<unknown> }) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y]) => ({ x, y })) });
  await touch('touchStart', [points[0]!]);
  for (const [i, p] of points.slice(1).entries()) {
    if (during?.at === i + 1) await during.run();
    await touch('touchMove', [p]);
  }
  await touch('touchEnd', []);
  await cdp.detach();
  await page.waitForTimeout(300);
}
/** `n` points from `a` to `b`. */
const line = (a: [number, number], b: [number, number], n = 12): [number, number][] =>
  Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);

const exposure = () =>
  page
    .locator('[data-scope="slider"][data-part="root"]')
    .filter({ hasText: /^Exposure/ })
    .first();
const exposureValue = async () => Number.parseFloat((await exposure().locator('button').textContent())!);
const exposureTrack = async () => (await exposure().locator('[data-part="control"]').boundingBox())!;
const panelScroll = () => modules().evaluate((el) => el.scrollTop);
/** Back to the top of the controls once a swipe's momentum has stopped (it would move them again). */
const panelToTop = async () => {
  for (let last = -1, now = await panelScroll(); now !== last; last = now, now = await panelScroll())
    await page.waitForTimeout(150);
  await modules().evaluate((el) => el.scrollTo(0, 0));
  await page.waitForTimeout(100);
};

test('a finger scrolls the controls over a slider; a tap on its track sets it there', async () => {
  const before = await exposureValue();
  const track = await exposureTrack();
  const y = track.y + track.height / 2;
  // Up the panel from the track, a little sideways as fingers go.
  await swipe(line([track.x + track.width * 0.2, y], [track.x + track.width * 0.2 + 12, y - 200]));
  assert.ok((await panelScroll()) > 50, 'the controls did not scroll');
  assert.equal(await exposureValue(), before, 'the scroll moved the slider');
  await panelToTop();
  // A tap on its label: nothing.
  const label = (await exposure().locator('[data-part="label"]').boundingBox())!;
  await swipe([[label.x + 10, label.y + label.height / 2]]);
  assert.equal(await exposureValue(), before, 'a tap on the label moved the slider');
  // A tap on the track, near its left end: there, as a click (±4 EV: about −3.6). Not
  // right after the last (two taps are a double click: the default).
  await page.waitForTimeout(600);
  const again = await exposureTrack();
  await swipe([[again.x + again.width * 0.05, again.y + again.height / 2]]);
  const tapped = await exposureValue();
  assert.ok(tapped < -3 && tapped > -4, `tapped to ${tapped}`);
});

test('a finger dragging sideways moves the slider by as much, from where it was, even from its label', async () => {
  const before = await exposureValue();
  const track = await exposureTrack();
  const y = track.y + track.height / 2;
  // From near the left end, a fifth of the track to the right: up, not down to the left end.
  await swipe(line([track.x + track.width * 0.05, y], [track.x + track.width * 0.25, y + 4]));
  const after = await exposureValue();
  assert.ok(after > before, `${before} → ${after}`);
  // About a fifth of the track's range (±4 EV here, so 1.6 EV): not to where the finger started.
  assert.ok(after - before > 1 && after - before < 2.2, `${before} → ${after}`);
  // From the label, above the track: the same, another fifth. To the right: the label is
  // at the screen's left edge, and a finger past it (points off the page) is delivered or
  // not depending on timing.
  // Scrolled, the label would slide under the module's sticky header.
  await panelToTop();
  const label = (await exposure().locator('[data-part="label"]').boundingBox())!;
  const ly = label.y + label.height / 2;
  await swipe(line([label.x + 10, ly], [label.x + 10 + track.width * 0.2, ly]));
  const back = await exposureValue();
  assert.ok(back - after > 1 && back - after < 2.2, `${after} → ${back}, from ${before}`);
  // Once moving, it keeps the finger, which drifts up and back down on the way: a tenth of
  // the track, a slow climb, another tenth.
  const x = (f: number) => track.x + track.width * f;
  const scrolled = await panelScroll();
  await swipe([
    ...line([x(0.1), y], [x(0.2), y]),
    ...line([x(0.2), y - 2], [x(0.2), y - 90], 30),
    ...line([x(0.2), y - 90], [x(0.3), y - 40]),
  ]);
  const kept = await exposureValue();
  assert.ok(kept - back > 1.2 && kept - back < 2, `${back} → ${kept}: the drag was dropped`);
  assert.equal(await panelScroll(), scrolled, 'the controls scrolled during a drag');
  // The browser cancelling the pointer midway, as iOS does when a finger slows down for its
  // long press: the touch goes on, and so does the drag.
  await page.evaluate(() =>
    window.addEventListener(
      'pointerdown',
      (e) => ((window as unknown as { lastPointer: number }).lastPointer = e.pointerId),
      true,
    ),
  );
  const cancel = () =>
    page.evaluate(() =>
      window.dispatchEvent(
        new PointerEvent('pointercancel', {
          pointerId: (window as unknown as { lastPointer: number }).lastPointer,
          pointerType: 'touch',
        }),
      ),
    );
  await swipe(line([x(0.3), y], [x(0.1), y], 20), { at: 6, run: cancel });
  const resumed = await exposureValue();
  assert.ok(kept - resumed > 1.2 && kept - resumed < 2, `${kept} → ${resumed}: the drag ended with the pointer`);
  // Committed: an entry in the history.
  await fromMenu('History');
  const history = page.locator('aside', { has: page.getByRole('button', { name: 'Close history' }) });
  await history
    .getByText(/^Exposure: ev/)
    .first()
    .waitFor();
  await closePanel('history');
});

test('history: the compare buttons show without hover', async () => {
  await fromMenu('History');
  const compare = page.getByRole('button', { name: 'Compare with this entry' }).first();
  await compare.waitFor();
  assert.equal(await compare.evaluate((el) => getComputedStyle(el).opacity), '1');
  await closePanel('history');
});

test('a preset is applied as a new instance from its + (no Shift on a phone)', async () => {
  // Every instance has its presets' button.
  const instances = page.getByRole('button', { name: / presets$/ });
  const before = await instances.count();
  await page.getByRole('button', { name: 'Exposure presets' }).first().tap();
  const vignette = page.getByRole('menuitem', { name: /Vignette/ });
  await vignette.getByRole('button', { name: /as a new instance/ }).tap();
  await vignette.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    (n) => document.querySelectorAll('button[aria-label$=" presets"]').length === n + 1,
    before,
  );
  // Undone and redone from the header.
  const count = (n: number) =>
    page.waitForFunction((n) => document.querySelectorAll('button[aria-label$=" presets"]').length === n, n);
  await header().getByRole('button', { name: 'Undo' }).tap();
  await count(before);
  await header().getByRole('button', { name: 'Redo' }).tap();
  await count(before + 1);
});

test('the crop bar is above the controls, the image left whole', async () => {
  await page.getByRole('button', { name: 'Crop', exact: true }).tap();
  const bar = page.locator('[data-mode-bar="crop"]');
  await bar.waitFor();
  const b = (await bar.boundingBox())!;
  const area = await box('[data-image-area]');
  assert.ok(b.y >= area.y + area.height - 1, 'the crop bar is over the image');
  assert.ok(b.x <= 1 && b.width >= PORTRAIT.width - 2, 'the crop bar is not as wide as the phone');
  // Finger-sized buttons.
  const cancel = (await bar.getByRole('button', { name: 'Cancel' }).boundingBox())!;
  assert.ok(cancel.height >= 35, `Cancel is ${cancel.height} px high`);
  await shot('crop');
  await bar.getByRole('button', { name: 'Cancel' }).tap();
  await bar.waitFor({ state: 'detached' });

  // The guides' bar, its six buttons: wrapped to the phone's width, none off it.
  await page.getByRole('button', { name: 'Guides', exact: true }).tap();
  const guides = page.locator('[data-mode-bar="guides"]');
  await guides.waitFor();
  const g = (await guides.boundingBox())!;
  assert.ok(g.y >= area.y + area.height - 1, 'the guides bar is over the image');
  for (const button of await guides.getByRole('button').all()) {
    const r = (await button.boundingBox())!;
    assert.ok(
      r.x >= 0 && r.x + r.width <= PORTRAIT.width && r.height >= 35,
      `${await button.textContent()}: ${JSON.stringify(r)}`,
    );
  }
  await shot('guides');
  await guides.getByRole('button', { name: 'Cancel' }).tap();
  await guides.waitFor({ state: 'detached' });
});

test('Compare from the header’s menu, its own menu opening under the header, on the screen', async () => {
  const openCompare = async () => {
    await header().getByRole('button', { name: 'Developer menu' }).tap();
    await page.getByRole('menuitem', { name: 'Compare…' }).tap();
  };
  await openCompare();
  const on = page.getByRole('menuitemcheckbox', { name: 'Compare', exact: true });
  await on.waitFor();
  const menu = (await page.locator('[role="menu"]', { has: on }).boundingBox())!;
  const top = await box('[data-developer-header]');
  assert.ok(
    menu.x >= 0 && menu.x + menu.width <= PORTRAIT.width,
    `the menu is off the screen: ${JSON.stringify(menu)}`,
  );
  assert.ok(menu.y >= top.y + top.height - 1, 'the menu is not under the header');
  await shot('compare-menu');
  await on.tap();
  await page.locator('canvas[data-image="compared"]').waitFor();
  // Its bar above the controls: what's compared, Change… (its menu again) and Done.
  const bar = page.locator('[data-mode-bar="compare"]');
  await bar.getByText('Comparing with').waitFor();
  const area = await box('[data-image-area]');
  assert.ok((await bar.boundingBox())!.y >= area.y + area.height - 1, 'the compare bar is over the image');
  await page.locator('[role="menu"]', { has: on }).waitFor({ state: 'hidden' });
  await shot('compare');
  await bar.getByRole('button', { name: 'Change…' }).tap();
  await on.waitFor();
  // Closed by a tap outside it (Esc would stop comparing too, and a phone has none).
  const title = await box('[data-developer-header]');
  // (Not at once: the menu listens for taps outside only once it has opened.)
  await page.waitForTimeout(300);
  await page.touchscreen.tap(title.x + 150, title.y + title.height / 2);
  await on.waitFor({ state: 'hidden' });
  assert.ok(await bar.isVisible(), 'closing the menu stopped comparing');
  await bar.getByRole('button', { name: 'Done' }).tap();
  await page.locator('canvas[data-image="compared"]').waitFor({ state: 'hidden' });
  await bar.waitFor({ state: 'detached' });
  // Or from its menu, as before.
  await openCompare();
  await on.tap();
  await page.locator('canvas[data-image="compared"]').waitFor();
  await openCompare();
  await on.tap();
  await page.locator('canvas[data-image="compared"]').waitFor({ state: 'hidden' });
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

test('signed in, Copy settings from the styles’ menu opens its dialog', async () => {
  const own = await browser.newPage({ viewport: PORTRAIT, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await own.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { id: 'u', email: 'a@b.c', name: 'A' } } });
    if (path === '/api/presets') return route.fulfill({ json: { presets: [] } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await own.goto(`http://localhost:${PORT}/develop`);
  await own.locator('input[type="file"]').setInputFiles(raw);
  await own.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  await own.locator('[data-developer-header]').getByRole('button', { name: 'Developer menu' }).tap();
  await own.getByRole('menuitem', { name: 'Styles…' }).tap();
  await own.getByRole('menuitem', { name: /Copy settings/ }).tap();
  const dialog = own.getByRole('dialog', { name: 'Copy settings' });
  await dialog.waitFor({ timeout: 5000 });
  await own.waitForTimeout(500);
  assert.ok(await dialog.isVisible(), 'the dialog closed right away');
  if (shots) await own.screenshot({ path: join(shots, 'copy-settings.png') });
  await dialog.getByRole('button', { name: 'Cancel' }).tap();
  await dialog.waitFor({ state: 'hidden' });
  await own.close();
});
