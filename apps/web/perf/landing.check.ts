/**
 * The landing page (roadmap M9): signed out, `/` shows it where the instance has it on
 * (`LANDING_PAGE`), the sign-in page otherwise; its demo develops a sample RAW file and
 * follows the sliders; it fits a phone and follows the system's light mode. API mocked. With `LANDING_SHOTS=dir`, saves
 * screenshots.
 *
 *   npm run test:landing -w @rawtisserie/web
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4184;
const shots = process.env.LANDING_SHOTS;

let server: PreviewServer;
let browser: Browser;

before(async () => {
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({ channel: 'chromium' });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** A page signed out, on an instance with the landing page or not, and invitations only. */
async function signedOut(page: Page, landingPage: boolean) {
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ status: 401, json: { error: 'Not logged in' } });
    if (path === '/api/auth/config') return route.fulfill({ json: { allowSignup: false, landingPage } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
}

/** The whole page, which scrolls inside the app's main box. */
async function fullShot(page: Page, name: string) {
  if (!shots) return;
  const { width } = page.viewportSize()!;
  const height = await page.evaluate(() => document.querySelector('main > div')!.scrollHeight);
  await page.setViewportSize({ width, height });
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('signed out, without the landing page: / is the sign-in page, which says it’s by invitation', async () => {
  const page = await browser.newPage();
  await signedOut(page, false);
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForURL(/\/login\?next=%2F$/);
  await page
    .getByText(/Full access to the library is by invitation only/)
    .first()
    .waitFor();
  await page.close();
});

test('signed out, a library address signs in first, landing page or not', async () => {
  const page = await browser.newPage();
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/?selected=abc`);
  await page.waitForURL(/\/login\?next=%2F%3Fselected%3Dabc$/);
  await page.close();
});

test('the landing page, and its demo developing a sample and following a slider', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(await page.getByRole('link', { name: /Try the developer/ }).getAttribute('href'), '/develop');
  assert.equal(await page.getByRole('link', { name: 'Log in' }).first().getAttribute('href'), '/login');
  await page
    .getByText(/Full access to the library is by invitation only/)
    .first()
    .waitFor();
  // Nothing of the demo loads before the visitor goes near it.
  assert.equal(await page.locator('canvas').count(), 0);
  if (shots) await page.screenshot({ path: `${shots}/landing-top.png` });

  await page.getByRole('button', { name: 'See it on a sample RAW' }).click();
  const image = page.getByRole('img', { name: /as developed/ });
  await image.waitFor({ timeout: 60_000 });
  const exposure = page.getByRole('slider', { name: 'Exposure' });
  await exposure.waitFor();
  await page.waitForFunction(() => !document.querySelector('[role="slider"][aria-disabled="true"]'));
  await page.waitForTimeout(500);
  const before = await image.screenshot();
  await exposure.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1500);
  const brighter = await image.screenshot();
  assert.notDeepEqual(brighter, before, 'the render follows the exposure slider');
  if (shots) await page.screenshot({ path: `${shots}/landing-demo.png` });

  // The mixer's hues are fine around 0, as in the developer: an arrow is a tenth of a
  // degree, and 60 % of the track is about 2°.
  await page.getByRole('tab', { name: 'Mixer' }).click();
  const hue = page.getByRole('group', { name: 'Red channel' }).getByRole('slider', { name: 'Hue' });
  await hue.focus();
  // (Signed with a minus sign, '−'.)
  const degreesOf = async () =>
    parseFloat((await hue.getAttribute('aria-valuetext'))!.replace('−', '-').replace('±', ''));
  const from = await degreesOf();
  await page.keyboard.press('ArrowRight');
  assert.equal(Math.round(((await degreesOf()) - from) * 10) / 10, 0.1);
  const track = (await page
    .getByRole('group', { name: 'Red channel' })
    .locator('[data-part="control"]')
    .first()
    .boundingBox())!;
  await page.mouse.click(track.x + track.width * 0.6, track.y + track.height / 2);
  const degrees = await degreesOf();
  assert.ok(degrees > 1 && degrees < 3, `60 % of the hue track is ${degrees}°`);
  // Capped before a primary passes its neighbour.
  await hue.focus();
  await page.keyboard.press('End');
  assert.equal(await hue.getAttribute('aria-valuetext'), '+55.0°');
  if (shots) await page.screenshot({ path: `${shots}/landing-mixer.png` });

  // Another sample replaces it.
  const red = await image.screenshot();
  await page.getByRole('button', { name: 'Sunset over Brooklyn' }).click();
  // The placeholder while it loads, then its first frame.
  const shown = (display: string) =>
    page.waitForFunction(
      (d) => document.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.style.display === d,
      display,
    );
  await shown('none');
  await shown('block');
  await page.waitForTimeout(500);
  assert.notDeepEqual(await image.screenshot(), red, 'another photo shows');
  await fullShot(page, 'landing-desktop');
  assert.deepEqual(errors, []);
  await page.close();
});

test('the landing page on a phone: nothing overflows, and the demo develops', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.getByRole('button', { name: 'See it on a sample RAW' }).tap();
  await page.getByRole('img', { name: /as developed/ }).waitFor({ timeout: 60_000 });
  const overflow = await page.evaluate(() => {
    const scroller = document.querySelector('main > div')!;
    return scroller.scrollWidth - scroller.clientWidth;
  });
  assert.equal(overflow, 0, 'the page scrolls sideways');
  // The last of the mixer's sliders in view, the image is still on screen, whole.
  await page.getByRole('tab', { name: 'Mixer' }).tap();
  const blue = page.getByRole('group', { name: 'Blue channel' }).getByRole('slider', { name: 'Saturation' });
  await blue.scrollIntoViewIfNeeded();
  const slider = (await blue.boundingBox())!;
  const image = (await page.getByRole('img', { name: /as developed/ }).boundingBox())!;
  assert.ok(
    image.y >= 0 && image.y + image.height <= slider.y,
    `the image is at ${image.y}, the slider at ${slider.y}`,
  );
  if (shots) await page.screenshot({ path: `${shots}/landing-phone-mixer.png` });
  await fullShot(page, 'landing-phone');
  assert.deepEqual(errors, []);
  await page.close();
});

test('the landing page follows the system to light mode, and the app stays dark', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: 'light' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  const look = () => page.evaluate(() => document.documentElement.className);
  assert.match(await look(), /\blight\b/);
  await page.getByRole('button', { name: 'See it on a sample RAW' }).click();
  await page.getByRole('img', { name: /as developed/ }).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(500);
  if (shots) await page.screenshot({ path: `${shots}/landing-light-demo.png` });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await page.emulateMedia({ colorScheme: 'light' });
  await fullShot(page, 'landing-light');
  await page.getByRole('link', { name: 'Log in' }).first().click();
  await page.waitForURL(/\/login$/);
  // Once the sign-in page is in (it loads lazily, the landing page still shown meanwhile).
  await page.getByRole('button', { name: 'Log in' }).waitFor();
  assert.equal(await look(), 'dark');
  assert.deepEqual(errors, []);
  await page.close();
});
