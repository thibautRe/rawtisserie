/**
 * The landing page (roadmap M9): signed out, `/` shows it where the instance has it on
 * (`LANDING_PAGE`), the sign-in page otherwise; its photos open the developer, its demo
 * develops a sample (with each frame's time) and continues there, a file of one's own
 * opens in the public one; it fits a phone and follows the system's light mode. API mocked. With `LANDING_SHOTS=dir`, saves
 * screenshots.
 *
 *   npm run test:landing -w @rawtisserie/web
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';
import { APP_TITLE, LANDING_TITLE, SUBHEAD } from '../src/landing/copy.ts';
import { SHOWCASE } from '../src/landing/handoff.ts';
import { landingHtml } from '../../server/src/landingPage.ts';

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
async function signedOut(page: Page, landingPage: boolean, allowSignup = false) {
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ status: 401, json: { error: 'Not logged in' } });
    if (path === '/api/auth/config') return route.fulfill({ json: { allowSignup, landingPage } });
    if (path.startsWith('/api/auth/invitations/')) return route.fulfill({ json: { storageQuota: null } });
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
    .getByText(/The library is by invitation only/)
    .first()
    .waitFor();
  await page.close();
});

test('signed out, the developer, signing in and signing up are tabs of one page', async () => {
  const page = await browser.newPage();
  const tabs = async () => (await page.getByRole('tab').allTextContents()).map((t) => t.trim()).join(', ');
  // The landing page's instance, by invitation: signing up is asking for one.
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/develop`);
  await page.getByRole('heading', { name: 'Develop a photo' }).waitFor();
  await page.getByRole('tab', { name: 'Sign up' }).waitFor();
  assert.equal(await tabs(), 'Log in, Sign up, Develop');
  await page.getByRole('tab', { name: 'Log in' }).click();
  await page.waitForURL(/\/login$/);
  await page.getByRole('button', { name: 'Log in' }).waitFor();
  await page.getByRole('tab', { name: 'Sign up' }).click();
  await page.waitForURL(/\/signup$/);
  const invitation = page.getByRole('link', { name: 'Request an invitation' });
  assert.equal(await invitation.getAttribute('href'), 'https://forms.gle/9QYkryvZgP6NBGjW7');
  if (shots) await page.screenshot({ path: `${shots}/signup-invitation.png` });
  // An invitation link, as /admin made them before /signup: its sign-up form, `next` kept.
  await page.goto(`http://localhost:${PORT}/login?invite=abc&next=%2Fsettings`);
  await page.waitForURL(/\/signup\?invite=abc&next=%2Fsettings$/);
  await page.getByText(/You’re invited, with unlimited storage/).waitFor();
  assert.equal(
    await page.getByRole('tab', { name: 'Log in' }).getAttribute('href'),
    '/login?next=%2Fsettings&invite=abc',
  );
  // The developer's samples: one opens in the developer, framed as its version is.
  await page.getByRole('tab', { name: 'Develop' }).click();
  await page.waitForURL(/\/develop$/);
  // A link (another tab with Cmd/Ctrl); off rawtisserie.com, the binned DNG.
  const stockholm = page.getByRole('link', { name: 'A blue car in Stockholm' });
  assert.equal(await stockholm.getAttribute('href'), '/develop?sample=stockholm');
  await stockholm.click();
  await page.locator('canvas').first().waitFor();
  // Back: the page it was opened from.
  await page.goBack();
  await page.getByRole('heading', { name: 'Develop a photo' }).waitFor();
  await page.close();

  // Without the landing page nor sign-ups, nothing to sign up to.
  const closed = await browser.newPage();
  await signedOut(closed, false);
  await closed.goto(`http://localhost:${PORT}/signup`);
  await closed.waitForURL(/\/login$/);
  await closed.getByRole('tab', { name: 'Log in' }).waitFor();
  assert.equal((await closed.getByRole('tab').allTextContents()).map((t) => t.trim()).join(', '), 'Log in, Develop');
  await closed.close();

  // Sign-ups open: the form, without an invitation.
  const open = await browser.newPage();
  await signedOut(open, false, true);
  await open.goto(`http://localhost:${PORT}/signup`);
  await open.getByRole('button', { name: 'Create account' }).waitFor();
  await open.close();
});

test('served as the landing page, it shows without waiting for the API, in the system’s mode', async () => {
  const page = await browser.newPage({ colorScheme: 'light' });
  // The page as the server sends it to a signed-out visit, and an API that hasn't answered.
  const html = landingHtml(readFileSync(`${root}/dist/index.html`, 'utf8'));
  await page.route(`http://localhost:${PORT}/`, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  // (Waiting for it, as the app did, it would show a spinner for ever.)
  await page.route('**/api/**', () => {});
  const looks: string[] = [];
  await page.exposeFunction('look', (l: string) => looks.push(l));
  // The colour mode the page has when it's first drawn, before the app runs.
  await page.addInitScript(() =>
    document.addEventListener('DOMContentLoaded', () =>
      (window as unknown as { look: (l: string) => void }).look(document.documentElement.className),
    ),
  );
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  assert.deepEqual(looks, ['light']);
  await page.close();
});

test('the terms and the privacy policy open from the landing page’s footer, and link to each other', async () => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.locator('footer').getByRole('link', { name: 'Terms' }).click();
  await page.waitForURL(/\/terms$/);
  await page.getByRole('heading', { level: 1, name: 'Terms of service' }).waitFor();
  assert.equal(await page.title(), 'Terms of service · RAWtisserie');
  if (shots) await fullShot(page, 'terms');
  // The terms point to the privacy policy.
  await page.getByRole('main').getByRole('link', { name: 'privacy policy' }).first().click();
  await page.getByRole('heading', { level: 1, name: 'Privacy policy' }).waitFor();
  assert.ok((await page.getByText('OVHcloud').count()) > 0);
  if (shots) await fullShot(page, 'privacy');
  assert.deepEqual(errors, []);
  await page.close();
});

test('signed out, a library address signs in first, landing page or not', async () => {
  const page = await browser.newPage();
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/?selected=abc`);
  await page.waitForURL(/\/login\?next=%2F%3Fselected%3Dabc$/);
  await page.close();
});

test('the landing page: its ways in, its screenshots, and its demo developing a sample and following a slider', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  // Its title is its headline, and its description its subhead, in the page as served too
  // (link previews read that).
  assert.equal(await page.title(), LANDING_TITLE);
  const served = await (await page.request.get(`http://localhost:${PORT}/`)).text();
  assert.match(served, new RegExp(`<title>${LANDING_TITLE}</title>`));
  assert.ok(served.includes(SUBHEAD), 'the description says what the subhead says');
  await page.getByText(SUBHEAD).waitFor();
  assert.equal(await page.getByRole('link', { name: /Develop a photo/ }).getAttribute('href'), '/develop');
  // The other way in: asking for an invitation, in another tab.
  const invitation = page.getByRole('link', { name: 'Request an invitation' });
  assert.equal(await invitation.getAttribute('href'), 'https://forms.gle/9QYkryvZgP6NBGjW7');
  assert.equal(await invitation.getAttribute('target'), '_blank');
  assert.equal(await page.getByRole('link', { name: 'Log in' }).first().getAttribute('href'), '/login');
  await page
    .getByText(/The cloud library is in private beta, by invitation/)
    .first()
    .waitFor();
  // Nothing of the pipeline loads on the landing page.
  assert.equal(await page.locator('canvas').count(), 0);
  if (shots) await page.screenshot({ path: `${shots}/landing-top.png` });

  // The header's tagline, at the top only (up to 50 px down).
  const tagline = page.getByTestId('header-tagline');
  const main = page.locator('main > div').first();
  assert.equal(await tagline.getAttribute('data-shown'), 'true');
  await main.evaluate((el) => el.scrollTo({ top: 40, behavior: 'instant' }));
  await page.waitForTimeout(100);
  assert.equal(await tagline.getAttribute('data-shown'), 'true');
  await main.evaluate((el) => el.scrollTo({ top: 120, behavior: 'instant' }));
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="header-tagline"]')!.hasAttribute('data-shown'),
  );
  await page.waitForTimeout(400);
  if (shots) await page.locator('header').screenshot({ path: `${shots}/landing-header-scrolled.png` });
  assert.equal(await tagline.evaluate((el) => getComputedStyle(el).opacity), '0');
  await main.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="header-tagline"]')!.hasAttribute('data-shown'),
  );
  await page.waitForTimeout(400);
  if (shots) await page.locator('header').screenshot({ path: `${shots}/landing-header-top.png` });

  // The gallery's photos open in the developer, through the showcase's share on
  // rawtisserie.com (this isn't it); hovered, a call to action pops up over them.
  const stockholm = page.getByRole('link', { name: /A blue car in Stockholm/ }).first();
  const developIn = `${SHOWCASE.origin}/shared/${SHOWCASE.share}/versions`;
  const stockholmDeveloper = `${developIn}/052225a6-9c60-41ce-b8ed-09a44b2c2e06/develop`;
  assert.equal(await stockholm.getAttribute('href'), stockholmDeveloper);
  assert.equal(await page.getByRole('link', { name: /: edit it in RAWtisserie/ }).count(), 9);
  const cta = stockholm.getByText('Edit', { exact: true });
  const ctaOpacity = () => cta.evaluate((e) => getComputedStyle(e).opacity);
  assert.equal(await ctaOpacity(), '0');
  await stockholm.hover();
  await page.waitForTimeout(500);
  assert.equal(await ctaOpacity(), '1');
  if (shots) await stockholm.screenshot({ path: `${shots}/landing-gallery-hover.png` });
  await page.mouse.move(0, 0);

  // "Decentrawhat?", explained.
  await page.getByRole('heading', { name: 'Decentrawhat?' }).scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: `${shots}/landing-decentralised.png` });

  await page.getByRole('heading', { name: 'Develop a RAW file, right here' }).scrollIntoViewIfNeeded();
  const image = page.getByRole('img', { name: /as developed/ });
  await image.waitFor({ timeout: 60_000 });
  const exposure = page.getByRole('slider', { name: 'Exposure' });
  await exposure.waitFor();
  await page.waitForFunction(() => !document.querySelector('[role="slider"][aria-disabled="true"]'));
  // Warmed up, it shows a frame's time before anything is touched.
  await page.getByTestId('frame-time').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  const before = await image.screenshot();
  await exposure.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1500);
  const brighter = await image.screenshot();
  assert.notDeepEqual(brighter, before, 'the render follows the exposure slider');
  // Each frame says how long it took, and on what.
  assert.match(await page.getByTestId('frame-time').innerText(), /^(GPU|CPU)\s+\d+(\.\d)?\s+ms$/);
  if (shots) await page.screenshot({ path: `${shots}/landing-demo.png` });

  // Speed edit: Q held, the mouse moves the exposure (brighter: the handoff below checks it); released, it stays.
  const box = (await image.boundingBox())!;
  const ev = async () => (await exposure.getAttribute('aria-valuetext'))!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const evBefore = await ev();
  const lit = await image.screenshot();
  await page.keyboard.down('q');
  await page.getByTestId('speed-hint').waitFor();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 10 });
  if (shots) await page.screenshot({ path: `${shots}/landing-speed-edit-demo.png` });
  await page.keyboard.up('q');
  await page.getByTestId('speed-hint').waitFor({ state: 'detached' });
  assert.notEqual(await ev(), evBefore, 'speed edit moved the exposure');
  await page.waitForTimeout(1000);
  assert.notDeepEqual(await image.screenshot(), lit, 'and the render followed');
  // Tapped, R takes white balance until a click; Esc puts it back. It opens its tab.
  const kelvin = page.getByRole('slider', { name: 'White balance' });
  const wb = await kelvin.getAttribute('aria-valuetext');
  await page.keyboard.press('r');
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 });
  assert.notEqual(await kelvin.getAttribute('aria-valuetext'), wb, 'the mouse moves white balance');
  await page.keyboard.press('Escape');
  assert.equal(await kelvin.getAttribute('aria-valuetext'), wb, 'Esc puts it back');
  // F, dynamic range scaling, on the Tone tab: all the default keys have their slider.
  // (Its tab opens with the key: the slider is read once it's there.)
  const range = page.getByRole('slider', { name: 'Dynamic range' });
  await page.keyboard.down('f');
  const scaling = await range.getAttribute('aria-valuetext');
  await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2, { steps: 5 });
  await page.keyboard.up('f');
  assert.notEqual(await range.getAttribute('aria-valuetext'), scaling, 'F moves the dynamic range');
  // AZERTY labels the same keys otherwise, here and in Speed edit's section.
  assert.equal(
    await page.locator('[data-scope="slider"]').filter({ hasText: 'Exposure' }).locator('kbd').innerText(),
    'Q',
  );
  await page.getByRole('group', { name: 'Keyboard layout' }).first().getByRole('button', { name: 'AZERTY' }).click();
  assert.equal(
    await page.locator('[data-scope="slider"]').filter({ hasText: 'Exposure' }).locator('kbd').innerText(),
    'A',
  );
  assert.match(
    (await page.getByRole('img', { name: /^Speed edit’s keys/ }).getAttribute('aria-label'))!,
    /^Speed edit’s keys: A exposure, Z contrast/,
  );
  await page.getByRole('group', { name: 'Keyboard layout' }).first().getByRole('button', { name: 'QWERTY' }).click();

  // Continued in the app: the sample's version, with the demo's settings in the address,
  // its framing (a module the demo hides) with them.
  const go = page.getByRole('link', { name: /Continue editing in RAWtisserie/ }).first();
  const address = new URL((await go.getAttribute('href'))!);
  assert.equal(address.pathname, new URL(`${developIn}/052225a6-9c60-41ce-b8ed-09a44b2c2e06/develop`).pathname);
  const handed = JSON.parse(Buffer.from(address.searchParams.get('demo')!, 'base64url').toString()) as {
    version: string;
    modules: Record<string, Record<string, unknown>>;
  };
  assert.equal(handed.version, '052225a6-9c60-41ce-b8ed-09a44b2c2e06');
  assert.ok(typeof handed.modules.exposure?.ev === 'number' && handed.modules.exposure.ev > 0, 'the brighter exposure');
  // (Its `autoCrop: 'aspect'` is the default: not sent.)
  assert.deepEqual(handed.modules.geometry, { angle: 0.67, vertical: 4.69 });
  assert.ok(handed.modules.filmic && handed.modules.colorCalibration, 'and the rest of what the demo set');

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

  // The modules, each a before and after that the pointer wipes across.
  const pairs = page.getByTestId('before-after');
  assert.equal(await pairs.count(), 5);
  const pair = pairs.first();
  await pair.scrollIntoViewIfNeeded();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="before-after"] img')].every(
      (i) => (i as HTMLImageElement).naturalWidth > 0,
    ),
  );
  const tile = (await pair.boundingBox())!;
  await page.mouse.move(tile.x + tile.width * 0.2, tile.y + tile.height / 2);
  assert.equal(await pair.evaluate((el) => el.style.getPropertyValue('--split')), '20.00%');
  if (shots) await page.screenshot({ path: `${shots}/landing-modules.png` });
  await page.mouse.move(0, 0);
  assert.equal(await pair.evaluate((el) => el.style.getPropertyValue('--split')), '50.00%');

  // Speed edit's keys, drawn, and a way back up to try them.
  await page.getByRole('img', { name: /^Speed edit’s keys/ }).scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: `${shots}/landing-speed-edit.png` });
  await page.getByRole('button', { name: 'Try it in the demo above' }).click();
  await page.waitForFunction(
    (el) => Math.abs(el!.getBoundingClientRect().top - 56) < 200,
    await page.getByRole('heading', { name: 'Develop a RAW file, right here' }).elementHandle(),
  );

  // Every screenshot loads once near.
  for (const name of [/^The library:/, /^The developer:/, /on a phone/]) {
    for (const screen of await page.getByRole('img', { name }).all()) {
      await screen.scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0,
        await screen.elementHandle(),
      );
    }
  }

  // The safe section's link opens its question in the FAQ, folded until then, and scrolls to it.
  const faq = page.getByRole('heading', { name: 'Questions' });
  const safe = page.getByRole('button', { name: 'How safe are my photos?' });
  const answer = page.getByText('Your originals are stored with OVHcloud in Gravelines');
  assert.equal(await safe.getAttribute('aria-expanded'), 'false');
  await page.getByRole('button', { name: 'How we keep your photos safe' }).click();
  await answer.waitFor();
  assert.equal(await safe.getAttribute('aria-expanded'), 'true');
  await page.waitForFunction((el) => Math.abs(el!.getBoundingClientRect().top - 56) < 160, await safe.elementHandle());
  if (shots) await page.screenshot({ path: `${shots}/landing-faq.png` });
  // Another opens beside it, by its question.
  await page.getByRole('button', { name: 'Does it work offline?' }).click();
  await page.getByText('Yes, if you run RAWtisserie on your own computer').waitFor();
  assert.equal(await safe.getAttribute('aria-expanded'), 'true');
  await page.getByRole('heading', { name: 'Who’s behind it' }).scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: `${shots}/landing-bottom.png` });
  await main.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
  await page.locator('footer').getByRole('button', { name: 'FAQ' }).click();
  await page.waitForFunction((el) => Math.abs(el!.getBoundingClientRect().top - 56) < 120, await faq.elementHandle());
  await fullShot(page, 'landing-desktop');

  // One's own file: picked, it opens in the public developer.
  await page.setViewportSize({ width: 1400, height: 900 });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open your own RAW file' }).click();
  await (await chooser).setFiles(fileURLToPath(new URL('../src/landing/samples/beach.dng', import.meta.url)));
  await page.waitForURL(/\/develop$/);
  // The app's own title, once off the landing page (it's put back when the page unmounts,
  // which may come a moment after the address changes).
  await page.waitForFunction((title) => document.title === title, APP_TITLE, { timeout: 10_000 });
  await page.getByText('beach.dng').first().waitFor({ timeout: 60_000 });
  assert.deepEqual(errors, []);
  await page.close();
});

test('the entry pages’ logo leads home, and /home is the landing page signed in too', async () => {
  // Signed out, the logo leads to /, the landing page.
  const out = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await signedOut(out, true);
  await out.goto(`http://localhost:${PORT}/login`);
  const logo = out.getByRole('link', { name: 'RAWtisserie home' });
  assert.equal(await logo.getAttribute('href'), '/');
  await logo.click();
  await out.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(new URL(out.url()).pathname, '/');
  // Without the landing page, /home is /: the sign-in page there.
  const plain = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await signedOut(plain, false);
  await plain.goto(`http://localhost:${PORT}/home`);
  await plain.waitForURL(/\/login/);
  await plain.close();
  await out.close();

  // Signed in, /home shows the landing page, which leads to the library rather than signing in.
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me')
      return route.fulfill({ json: { user: { id: 'u', email: 'a@b.c', displayName: 'A', isAdmin: false } } });
    if (path === '/api/auth/config') return route.fulfill({ json: { allowSignup: false, landingPage: true } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.goto(`http://localhost:${PORT}/home`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Your library' }).getAttribute('href'), '/');
  assert.equal(await page.getByRole('link', { name: 'Log in' }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'RAWtisserie', exact: true }).getAttribute('href'), '/home');
  assert.deepEqual(errors, []);
  await page.close();
});

test('the gallery’s call to action fits every photo, portrait ones on a medium screen included', async () => {
  for (const width of [800, 1100, 1600]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await signedOut(page, true);
    await page.goto(`http://localhost:${PORT}/`);
    const tiles = page.getByRole('link', { name: /: edit it in RAWtisserie/ });
    await tiles.first().waitFor();
    for (const tile of await tiles.all()) {
      if (!(await tile.isVisible())) continue;
      await tile.hover();
      await page.waitForTimeout(450);
      const box = (await tile.boundingBox())!;
      const cta = (await tile.getByText('Edit', { exact: true }).boundingBox())!;
      const name = `${await tile.getAttribute('aria-label')} at ${width} px`;
      assert.ok(cta.x >= box.x && cta.x + cta.width <= box.x + box.width, `${name}: ${cta.width} of ${box.width}`);
      if (shots && width === 800) await tile.screenshot({ path: `${shots}/landing-tile-${width}-${box.x | 0}.png` });
    }
    await page.close();
  }
});

test('the gallery develops as the page scrolls, pinned, and stays developed without motion', async () => {
  for (const [viewport, reducedMotion] of [
    [{ width: 1440, height: 900 }, 'no-preference'],
    [{ width: 390, height: 844 }, 'no-preference'],
    [{ width: 1440, height: 900 }, 'reduce'],
  ] as const) {
    const page = await browser.newPage({ viewport, reducedMotion });
    await signedOut(page, true);
    await page.goto(`http://localhost:${PORT}/`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    const main = page.locator('main > div').first();
    const gallery = page.getByRole('group', { name: 'Photos developed in RAWtisserie' });
    const state = async (top: number) => {
      await main.evaluate((el, top) => el.scrollTo({ top, behavior: 'instant' }), top);
      await page.waitForTimeout(150);
      return page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('[data-developed]')!;
        return { developed: el.dataset.developed, wipe: el.style.getPropertyValue('--wipe') };
      });
    };
    const name = `${viewport.width} px, ${reducedMotion}`;
    if (reducedMotion === 'reduce') {
      // No wipe: the photos as shot are hidden, and the edits there from the start.
      assert.equal((await state(0)).wipe, '', name);
      assert.equal(await page.locator('[data-pin-room]').isVisible(), false, name);
      await page.close();
      continue;
    }
    assert.deepEqual(await state(0), { developed: 'false', wipe: '0.00%' }, name);
    // Where it's pinned (`PIN_TOP`, under the header) from: however tall the hero is.
    const pinnedFrom = (await gallery.boundingBox())!.y - 72;
    const partly = await state(pinnedFrom + viewport.height * 0.1);
    assert.equal(partly.developed, 'partly', `${name}: ${partly.wipe}`);
    // Pinned meanwhile: the gallery doesn't move as the page scrolls on.
    const y = (await gallery.boundingBox())!.y;
    await state(pinnedFrom + viewport.height * 0.3);
    assert.equal((await gallery.boundingBox())!.y, y, `${name}: the gallery moved`);
    // The photos' links answer through the photos as shot.
    const link = page.getByRole('link', { name: /: edit it in RAWtisserie/ }).first();
    assert.equal(
      await link.evaluate((el) =>
        el.contains(
          document.elementFromPoint(el.getBoundingClientRect().right - 10, el.getBoundingClientRect().top + 10),
        ),
      ),
      true,
      name,
    );
    assert.deepEqual(await state(viewport.height * 2), { developed: 'true', wipe: '100.00%' }, name);
    await page.close();
  }
});

test('the landing page on a phone: nothing overflows, and the demo develops', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  // Without hover, only the gallery's first photo shows its "Edit".
  assert.equal(await page.evaluate(() => matchMedia('(hover: none)').matches), true, 'the phone has hover');
  const shown = await page.locator('[role="listitem"]:visible').evaluateAll((tiles) =>
    tiles.map((t) => {
      const pill = [...t.querySelectorAll('*')].findLast((e) => e.textContent === 'Edit' && e.children.length > 0);
      return pill ? getComputedStyle(pill).opacity : 'none';
    }),
  );
  assert.ok(shown.length > 3, `${shown.length} tiles`);
  assert.deepEqual(shown, ['1', ...shown.slice(1).map(() => '0')]);
  await page.getByRole('heading', { name: 'Develop a RAW file, right here' }).scrollIntoViewIfNeeded();
  await page.getByRole('img', { name: /as developed/ }).waitFor({ timeout: 60_000 });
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
  // No speed edit without a mouse: no way back up to it.
  assert.equal(await page.getByRole('button', { name: 'Try it in the demo above' }).isVisible(), false);
  // Every image in, down to the footer.
  for (const image of await page.locator('img:visible').all()) {
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction((el) => el instanceof HTMLImageElement && el.complete, await image.elementHandle());
  }
  await page.locator('footer').scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(() => {
    const scroller = document.querySelector('main > div')!;
    return scroller.scrollWidth - scroller.clientWidth;
  });
  assert.equal(overflow, 0, 'the page scrolls sideways');
  await fullShot(page, 'landing-phone');
  assert.deepEqual(errors, []);
  await page.close();
});

test('the landing page follows the system to light mode, and the sign-in page too', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: 'light' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signedOut(page, true);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  const look = () => page.evaluate(() => document.documentElement.className);
  assert.match(await look(), /\blight\b/);
  await page.getByRole('heading', { name: 'Your library goes where you go' }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  if (shots) await page.screenshot({ path: `${shots}/landing-light-fast.png` });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await page.emulateMedia({ colorScheme: 'light' });
  await fullShot(page, 'landing-light');
  await page.getByRole('link', { name: 'Log in' }).first().click();
  await page.waitForURL(/\/login$/);
  // Once the sign-in page is in (it loads lazily, the landing page still shown meanwhile).
  await page.getByRole('button', { name: 'Log in' }).waitFor();
  assert.equal(await look(), 'light paper');
  assert.deepEqual(errors, []);
  await page.close();
});
