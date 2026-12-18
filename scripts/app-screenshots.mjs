#!/usr/bin/env node
/**
 * The screenshots of the app that the landing page and the README show, taken again from
 * rawtisserie.com (after a deploy that changes what they show):
 *
 *   node scripts/app-screenshots.mjs [https://rawtisserie.com]
 *
 * It opens a browser window on the sign-in page and waits for you to sign in, then
 * captures the library and the developer (1512 × 865 at 2×: a 14" MacBook's window), set up
 * as the screenshots were made by hand (`PREFERENCES`, the module panel scrolled to
 * `MODULE`), and writes:
 *
 * - apps/web/src/landing/screens/library.avif and developer.avif (1600 px wide);
 * - apps/web/src/landing/screens/phone-library.avif and phone-developer.avif: the same on a
 *   390 × 844 phone (3×, resized to 780 px wide), in a second browser that gets the session
 *   in memory (`storageState`), never written;
 * - docs/images/developer.avif, the developer in a window frame (`frame-screenshot.mjs`).
 *
 * Nothing of the session is kept: the browser's profile is a temporary folder, deleted when
 * the script ends, whichever way it ends (Ctrl+C included), so you sign in every time. No
 * credentials or cookies are written anywhere else.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const base = (process.argv[2] ?? 'https://rawtisserie.com').replace(/\/$/, '');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A version in the Socials tag, shown by both: the photo selected in the library, and developed. */
const VERSION = '052225a6-9c60-41ce-b8ed-09a44b2c2e06';
const SHOTS = {
  library: `/?tag=Socials&selected=${VERSION}`,
  developer: `/versions/${VERSION}/develop`,
};
const VIEWPORT = { width: 1512, height: 865 };
/** The phone's shots: the library (nothing selected, which would open the photo) and the developer. */
const PHONE_SHOTS = {
  'phone-library': '/?tag=Socials',
  'phone-developer': `/versions/${VERSION}/develop`,
};
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
/**
 * Display preferences the app keeps in localStorage, set before each page loads (the
 * profile starts empty): the vectorscope at 2× and the history open in the developer, five
 * photos a row in the library.
 */
const PREFERENCES = {
  'developer.scope': JSON.stringify({ open: true, mode: 'vectorscope', zoom: 2, luma: false }),
  'developer.history': JSON.stringify({ open: true }),
  'library.columns': '5',
};
/** The module the developer's panel is scrolled to: its header at the top. */
const MODULE = 'Color balance';
/** How long a page settles once it looks ready: the last previews, the full-size render. */
const SETTLE_MS = 4000;
/** How long to wait for you to sign in. */
const SIGN_IN_MS = 10 * 60_000;

const profile = mkdtempSync(join(tmpdir(), 'rawtisserie-shots-'));
const wipe = () => rmSync(profile, { recursive: true, force: true });
let context;
// Ctrl+C: close the browser (it writes to its profile until then), then wipe.
process.on('SIGINT', async () => {
  await context?.close().catch(() => {});
  wipe();
  process.exit(130);
});

try {
  context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'dark',
  });
  await context.addInitScript(
    ({ origin, preferences }) => {
      if (location.origin !== origin) return;
      for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, value);
    },
    { origin: new URL(base).origin, preferences: PREFERENCES },
  );
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`${base}/login`);
  console.log('Sign in in the browser window; the screenshots start once you are signed in.');
  const deadline = Date.now() + SIGN_IN_MS;
  while (!(await context.request.get(`${base}/api/auth/me`)).ok()) {
    if (Date.now() > deadline) throw new Error('Not signed in after 10 minutes.');
    await page.waitForTimeout(1000);
  }

  /** Waits for a page to be ready: its photos in, or the developer's photo and panels (scrolled to `MODULE`). */
  const ready = async (page, developer, scroll) => {
    if (!developer) {
      await page.locator('[data-photo-id], img').first().waitFor({ timeout: 60_000 });
      await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 60_000 });
    } else {
      await page.locator('canvas[data-image="edited"]').first().waitFor({ timeout: 120_000 });
      // Its panels are inert until the photo is in.
      await page.waitForFunction(() => !document.querySelector('aside[inert], aside > [inert]'), null, {
        timeout: 120_000,
      });
      // The module's block (`data-instance`), found by its switch, scrolled to the panel's top.
      const module = page.locator(`[data-instance]:has([aria-label="Enable ${MODULE}"])`).first();
      await module.waitFor({ timeout: 30_000 });
      if (scroll) await module.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    }
  };

  const shots = {};
  for (const [name, path] of Object.entries(SHOTS)) {
    await page.goto(`${base}${path}`);
    await ready(page, name === 'developer', true);
    // No pointer over anything, no focus ring.
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.waitForTimeout(SETTLE_MS);
    shots[name] = await page.screenshot();
    console.log(`Captured the ${name}.`);
  }

  // The phone's, signed in as the same user: the session handed over in memory.
  const phoneBrowser = await chromium.launch();
  try {
    const phone = await phoneBrowser.newContext({
      ...PHONE,
      colorScheme: 'dark',
      storageState: await context.storageState(),
    });
    const phonePage = await phone.newPage();
    for (const [name, path] of Object.entries(PHONE_SHOTS)) {
      await phonePage.goto(`${base}${path}`);
      await ready(phonePage, name === 'phone-developer', false);
      await phonePage.waitForTimeout(SETTLE_MS);
      shots[name] = await phonePage.screenshot();
      console.log(`Captured the ${name}.`);
    }
  } finally {
    await phoneBrowser.close();
  }
  await context.close();
  context = undefined;

  for (const [name, png] of Object.entries(shots)) {
    const out = join(root, 'apps/web/src/landing/screens', `${name}.avif`);
    const { width, height, size } = await sharp(png)
      .resize({ width: name.startsWith('phone-') ? 780 : 1600 })
      .avif({ quality: 60, effort: 6 })
      .toFile(out);
    console.log(`${out}: ${width} × ${height}, ${Math.round(size / 1024)} KB`);
  }
  // The README's: the developer at full size, framed.
  const png = join(profile, 'developer.png');
  await sharp(shots.developer).toFile(png);
  execFileSync('node', [join(root, 'scripts/frame-screenshot.mjs'), png, join(root, 'docs/images/developer.avif')], {
    stdio: 'inherit',
  });
} catch (error) {
  // Ctrl+C (Playwright closes the browser itself) or the window closed by hand.
  if (!/has been closed/.test(String(error))) throw error;
  console.log('Stopped: the browser was closed. Nothing was written.');
  process.exitCode = 1;
} finally {
  await context?.close().catch(() => {});
  wipe();
}
