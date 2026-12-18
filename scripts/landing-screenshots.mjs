#!/usr/bin/env node
/**
 * The landing page's screenshots that need no account, taken again from rawtisserie.com
 * through the showcase's link share (`SHOWCASE` in `landing/handoff.ts`) after a deploy
 * that changes what they show:
 *
 *   node scripts/landing-screenshots.mjs [https://rawtisserie.com]
 *
 * It writes, in apps/web/src/landing/screens/:
 *
 * - phone-developer.avif and phone-library.avif: the developer and the shared library on
 *   a 390 × 844 phone (3×, resized to 780 px wide).
 *
 * The library and developer screenshots of a signed-in library are
 * `scripts/app-screenshots.mjs`'s. Nothing is signed in here: a fresh browser, no profile.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const base = (process.argv[2] ?? 'https://rawtisserie.com').replace(/\/$/, '');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'apps/web/src/landing/screens');

/** The showcase share and its Stockholm photo (`handoff.ts`, `samples.ts`). */
const SHARE = '3XOygjfmlyi00zHCYwYWHnnlaA-jiEgOLidUPcLaN60';
const VERSION = '052225a6-9c60-41ce-b8ed-09a44b2c2e06';
const DEVELOPER = `/shared/${SHARE}/versions/${VERSION}/develop`;
const LIBRARY = `/shared/${SHARE}`;
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
/** How long a page settles once it looks ready: the last previews, the full-size render. */
const SETTLE_MS = 5000;

const browser = await chromium.launch();

async function shoot(device, path, ready, act) {
  const context = await browser.newContext({ ...device, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(base + path);
  await ready(page);
  await page.waitForTimeout(SETTLE_MS);
  await act?.(page);
  const png = await page.screenshot();
  await context.close();
  return png;
}

const developed = async (page) => {
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  await page.waitForFunction(() => !document.querySelector('aside[inert], aside > [inert]'), null, {
    timeout: 120_000,
  });
};
const listed = async (page) => {
  await page.locator('img').first().waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 60_000 });
};

async function write(name, png, { width } = {}) {
  let image = sharp(png);
  if (width) image = image.resize({ width });
  const file = join(out, `${name}.avif`);
  const info = await image.avif({ quality: 60, effort: 6 }).toFile(file);
  console.log(`${file}: ${info.width} × ${info.height}, ${Math.round(info.size / 1024)} KB`);
}

try {
  await write('phone-developer', await shoot(PHONE, DEVELOPER, developed), { width: 780 });
  await write('phone-library', await shoot(PHONE, LIBRARY, listed), { width: 780 });
} finally {
  await browser.close();
}
