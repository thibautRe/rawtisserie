#!/usr/bin/env node
/**
 * A screenshot in a window frame (a dark title bar with its three buttons, a shadow), on a
 * transparent background, as AVIF: the README's image (docs/images/developer.avif).
 *
 *   node scripts/frame-screenshot.mjs shot.png docs/images/developer.avif [title]
 *
 * The screenshot is laid out 1512 px wide (a Retina capture of a full 14" MacBook screen,
 * 3024 px, at its own scale) and rendered at 1.25×. Playwright draws the frame (its
 * Chromium: `npx playwright install chromium` once), sharp encodes it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const [input, output, title = 'RAWtisserie'] = process.argv.slice(2);
if (!input || !output) {
  console.error('Usage: node scripts/frame-screenshot.mjs shot.png out.avif [title]');
  process.exit(1);
}

const WIDTH = 1512;
const SCALE = 1.25;
const escape = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const html = `<!doctype html><html><head><style>
html,body{margin:0;background:transparent}
.stage{padding:56px 72px 88px;display:inline-block}
.win{width:${WIDTH}px;border-radius:12px;overflow:hidden;background:#1e1e1e;
  box-shadow:0 0 0 1px rgba(0,0,0,.55),inset 0 0 0 1px rgba(255,255,255,.08),
  0 24px 60px rgba(0,0,0,.35),0 8px 18px rgba(0,0,0,.25)}
.bar{height:38px;display:flex;align-items:center;position:relative;background:#2b2b2b;border-bottom:1px solid #111}
.dots{display:flex;gap:8px;padding-left:14px}
.dots i{width:12px;height:12px;border-radius:50%;display:block;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.3)}
.title{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  font:500 13px -apple-system,BlinkMacSystemFont,sans-serif;color:#a8a8a8}
img{display:block;width:100%}
</style></head><body><div class="stage"><div class="win">
<div class="bar"><div class="dots"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div><div class="title">${escape(title)}</div></div>
<img src="${pathToFileURL(resolve(input)).href}"></div></div></body></html>`;

const dir = mkdtempSync(join(tmpdir(), 'frame-'));
try {
  writeFileSync(join(dir, 'frame.html'), html);
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: SCALE, viewport: { width: 1800, height: 1200 } });
  await page.goto(pathToFileURL(join(dir, 'frame.html')).href);
  await page.waitForLoadState('networkidle');
  const png = await page.locator('.stage').screenshot({ omitBackground: true });
  await browser.close();
  const { width, height, size } = await sharp(png).avif({ quality: 60, effort: 6 }).toFile(output);
  console.log(`${output}: ${width} × ${height}, ${Math.round(size / 1024)} KB`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
