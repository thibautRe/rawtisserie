/**
 * Drawing shapes in a real browser, on the production build of the public `/develop`
 * page: the path tool's bar, its preview of the next segment, and its own undo.
 *
 *   npm run test:shapes -w @rawtisserie/web
 *
 * Tests share one page, in order. PERF_RAW picks the file (default: the golden Sony ARW,
 * see scripts/fetch-golden-raws.sh); SHAPES_SHOTS=dir saves screenshots.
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
const shots = process.env.SHAPES_SHOTS;
const PORT = 4185;

let server: PreviewServer;
let browser: Browser;
let page: Page;

before(async () => {
  assert.ok(existsSync(raw), `No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  if (shots) mkdirSync(shots, { recursive: true });
  await build({ root, logLevel: 'error' });
  server = await preview({ root, logLevel: 'warn', preview: { port: PORT, strictPort: true } });
  browser = await chromium.launch({ channel: 'chromium' });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  // Assessment mode is on by default: these start without it, and turn it on to test it.
  await page.addInitScript(() => {
    if (localStorage.getItem('developer.assessment') === null) localStorage.setItem('developer.assessment', '0');
  });
  page.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  await page.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
  await page.goto(`http://localhost:${PORT}/develop`);
  await page.locator('input[type="file"]').setInputFiles(raw);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  // The history (folded at first) shows what each edit committed.
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.waitForTimeout(1500);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const shot = async (name: string) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }));
const bar = () => page.locator('[data-path-bar]');
const apply = () => bar().getByRole('button', { name: 'Apply' });
/** The history's rows, newest first. */
const entries = () => page.getByRole('button', { name: /^Compared? with this entry$/ }).count();
/** A place on the image, as fractions of its width and height. */
async function on(x: number, y: number): Promise<[number, number]> {
  const b = (await page.locator('canvas[data-image="edited"]').boundingBox())!;
  return [b.x + b.width * x, b.y + b.height * y];
}
const previews = () => page.locator('[data-path-preview]').count();

/** A mode's bar stays off the image (or its window: assessment's frame). */
const clearOfImage = (bar: string, image = 'canvas[data-image="edited"]') =>
  page.waitForFunction(
    ([barAt, imageAt]) => {
      const b = document.querySelector(barAt)?.getBoundingClientRect();
      const i = document.querySelector(imageAt)?.getBoundingClientRect();
      if (!b || !i || !b.height || !i.height) return false;
      return i.bottom <= b.top || b.bottom <= i.top || i.right <= b.left || b.right <= i.left;
    },
    [bar, image] as const,
    { timeout: 5000 },
  );

test('the path tool has a bar like the crop’s, previews the next segment, and undoes its own nodes', async () => {
  // Exposure's mask (its settings open with it), drawn with the path tool.
  await page
    .locator('[data-scope="switch"][data-part="root"]')
    .filter({ has: page.locator('input[aria-label="Exposure mask"]') })
    .locator('[data-part="control"]')
    .click();
  // Its tools come before retouch's.
  await page.getByRole('button', { name: 'Hide the mask settings' }).waitFor();
  const image = () => page.locator('canvas[data-image="edited"]').boundingBox();
  const placed = await image();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  // The bar's room is kept without a mode: the image stays where it was.
  await page.waitForTimeout(500);
  assert.deepEqual(await image(), placed);
  await clearOfImage('[data-path-bar]');
  assert.equal(await apply().isDisabled(), true);
  const before = await entries();

  // A node, then the pointer elsewhere: a dashed segment shows where the next one goes.
  await page.mouse.click(...(await on(0.3, 0.3)));
  assert.equal(await previews(), 0);
  await page.mouse.move(...(await on(0.6, 0.3)));
  assert.equal(await previews(), 1);
  await page.mouse.click(...(await on(0.6, 0.3)));
  await page.mouse.move(...(await on(0.5, 0.7)));
  await shot('path-preview');
  assert.equal(await apply().isDisabled(), true);
  await page.mouse.click(...(await on(0.5, 0.7)));
  assert.equal(await apply().isEnabled(), true);

  // Undo takes the last node off, redo puts it back; the history doesn't move.
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await apply().isDisabled(), true);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  assert.equal(await apply().isEnabled(), true);
  assert.equal(await entries(), before);

  // Apply: the shape is in the history, and the tool is left.
  await apply().click();
  await bar().waitFor({ state: 'detached' });
  // With its three nodes (selected: their handles show), none under the button.
  assert.equal(await page.locator('svg rect[style*="cursor: move"]').count(), 3);
  await page.getByText('Exposure: mask shape added').waitFor();
  assert.equal(await entries(), before + 1);
  await shot('path-applied');
});

test('undo without nodes leaves the path tool, and leaves the history alone', async () => {
  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  await page.mouse.click(...(await on(0.2, 0.6)));
  await page.keyboard.press('ControlOrMeta+z');
  await bar().waitFor();
  await page.keyboard.press('ControlOrMeta+z');
  await bar().waitFor({ state: 'detached' });
  assert.equal(await entries(), before);
  await page.getByText('Exposure: mask shape added').waitFor();
});

test('Cancel drops the path and leaves the tool', async () => {
  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await page.mouse.click(...(await on(0.2, 0.2)));
  await page.mouse.click(...(await on(0.4, 0.2)));
  await bar().getByRole('button', { name: 'Cancel' }).click();
  await bar().waitFor({ state: 'detached' });
  assert.equal(await entries(), before);
});

test('drawing inside another shape adds nodes, and Esc keeps the path as Enter does', async () => {
  // A large ellipse over most of the image, dragged from one corner of its box to the other.
  await page
    .getByRole('button', { name: /^Ellipse/ })
    .first()
    .click();
  const [cx, cy] = await on(0.1, 0.1);
  const [ex, ey] = await on(0.9, 0.9);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(ex, ey, { steps: 5 });
  await page.mouse.up();
  await page.getByText('Exposure: mask shape added').first().waitFor();
  const before = await entries();

  // The path's nodes, all inside it: none selects or moves the ellipse.
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  for (const [x, y] of [
    [0.45, 0.45],
    [0.55, 0.45],
    [0.5, 0.55],
  ] as const)
    await page.mouse.click(...(await on(x, y)));
  assert.equal(await apply().isEnabled(), true);
  assert.equal(await entries(), before);

  await page.keyboard.press('Escape');
  await bar().waitFor({ state: 'detached' });
  assert.equal(await entries(), before + 1);
});

test('a path may have nodes outside the image, previewed there too', async () => {
  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  await page.mouse.click(...(await on(0.3, 0.3)));
  // Above the image, in the grey around it.
  const outside = await on(0.5, -0.1);
  await page.mouse.move(...outside);
  assert.equal(await previews(), 1);
  await page.mouse.click(...outside);
  await page.mouse.click(...(await on(0.7, 0.3)));
  assert.equal(await apply().isEnabled(), true);
  await shot('path-outside');
  await apply().click();
  await bar().waitFor({ state: 'detached' });
  assert.equal(await entries(), before + 1);
});

test('in assessment, a path may have nodes on the frame and the surround too', async () => {
  const assessment = page.getByRole('button', { name: /Assessment/ });
  await assessment.click();
  await page.waitForTimeout(1500);
  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  await clearOfImage('[data-path-bar]', '[data-image-window]');
  await page.mouse.click(...(await on(0.3, 0.3)));
  // Above the image: over its white frame, then the grey around it.
  for (const y of [-0.02, -0.15]) {
    const at = await on(0.5, y);
    await page.mouse.move(...at);
    assert.equal(await previews(), 1, `preview at ${y}`);
  }
  await page.mouse.click(...(await on(0.5, -0.15)));
  await page.mouse.click(...(await on(0.7, 0.3)));
  await shot('path-assessment');
  await apply().click();
  await bar().waitFor({ state: 'detached' });
  assert.equal(await entries(), before + 1);
  assert.equal(await page.locator('svg rect[style*="cursor: move"]').count(), 3);
  await assessment.click();
});

test('the brush shows where it paints before a stroke, its size and hardness, over assessment’s frame too', async () => {
  const assessment = page.getByRole('button', { name: /Assessment/ });
  await assessment.click();
  await page.waitForTimeout(1500);
  await page
    .getByRole('button', { name: /^Brush/ })
    .first()
    .click();
  const cursor = page.locator('[data-brush-cursor]');
  // Over the image, then over the frame: no press needed.
  await page.mouse.move(...(await on(0.5, 0.5)));
  await cursor.waitFor();
  await page.mouse.move(...(await on(0.5, -0.02)));
  const rings = () =>
    cursor.locator('circle[fill="none"]').evaluateAll((cs) => [...new Set(cs.map((c) => Number(c.getAttribute('r'))))]);
  const [outer, inner] = await rings();
  // The solid part at the default hardness (60 %), inside the reach.
  assert.ok(Math.abs(inner! / outer! - 0.6) < 0.01, `${inner} of ${outer}`);
  await shot('brush-cursor-assessment');
  // A bigger brush, a bigger circle.
  const size = page.getByRole('slider', { name: 'Brush size' });
  await size.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.mouse.move(...(await on(0.5, 0.5)));
  await page.mouse.move(...(await on(0.5, -0.02)));
  assert.ok((await rings())[0]! > outer!, 'grows with the brush size');
  // Off the stage, it goes.
  await page.mouse.move(5, 5);
  await cursor.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await assessment.click();
});

test('in assessment zoomed in, the frame stays and a path may still have nodes around it', async () => {
  const assessment = page.getByRole('button', { name: /Assessment/ });
  await assessment.click();
  await page.waitForTimeout(1500);
  // The image's window (its white frame included), which stays where it is when zooming.
  const win = async () =>
    (
      await page
        .locator('canvas[data-image="edited"]')
        .evaluateHandle((c) => c.parentElement!.parentElement!.parentElement!)
    )
      .asElement()!
      .boundingBox()
      .then((b) => b!);
  const w = await win();
  // A slow zoom in, caught midway: the image stays inside the frame.
  await page.mouse.move(w.x + w.width / 2, w.y + w.height / 2);
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(50);
  await shot('assessment-zooming');
  const inside = await page.locator('canvas[data-image="edited"]').evaluate((c) => {
    const clip = c.parentElement!.parentElement!.getBoundingClientRect();
    const frame = c.parentElement!.parentElement!.parentElement!.getBoundingClientRect();
    return clip.left > frame.left && clip.top > frame.top && clip.right < frame.right && clip.bottom < frame.bottom;
  });
  assert.ok(inside, 'the image is clipped inside its frame');
  await page.getByTitle(/^Zoom:/).click();
  await page.getByRole('menuitemradio', { name: '100 %' }).click();
  await page.waitForTimeout(1500);

  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  const at = (x: number, y: number): [number, number] => [w.x + w.width * x, w.y + w.height * y];
  await page.mouse.click(...at(0.3, 0.3));
  // Above the window: in the surround.
  const outside: [number, number] = [w.x + w.width / 2, w.y - 25];
  await page.mouse.move(...outside);
  assert.equal(await previews(), 1);
  await page.mouse.click(...outside);
  await page.mouse.click(...at(0.7, 0.3));
  await shot('assessment-zoomed-path');
  await apply().click();
  await bar().waitFor({ state: 'detached' });
  assert.equal(await entries(), before + 1);
  assert.equal(await page.locator('svg rect[style*="cursor: move"]').count(), 3);
  await page.getByTitle(/^Zoom:/).click();
  await page.getByRole('menuitemradio', { name: 'Fit' }).click();
  await assessment.click();
});

test('comparing leaves the drawing tool, keeping the path; a tool picked while comparing stops it', async () => {
  const comparing = () => page.getByRole('button', { name: 'Compare', exact: true }).getAttribute('aria-pressed');
  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  for (const [x, y] of [
    [0.2, 0.2],
    [0.4, 0.2],
    [0.3, 0.4],
  ] as const)
    await page.mouse.click(...(await on(x, y)));
  // Compare on: the path is applied and the tool left.
  await page.keyboard.press('y');
  await bar().waitFor({ state: 'detached' });
  assert.equal(await comparing(), 'true');
  assert.equal(await entries(), before + 1);
  // A tool picked while comparing: the comparison stops.
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await bar().waitFor();
  assert.equal(await comparing(), 'false');
  await page.keyboard.press('Escape');
});

test('the modes over the image are one at a time, each left keeping what it did', async () => {
  const cropBar = page.locator('[data-mode-bar="crop"]');
  const drawBar = page.locator('[data-mode-bar="draw"]');
  const pickBar = page.locator('[data-mode-bar="pick"]');
  // A path drawn, then the crop: the path is applied, the crop's bar takes the place.
  const before = await entries();
  await page.getByRole('button', { name: /^Path/ }).first().click();
  for (const [x, y] of [
    [0.2, 0.2],
    [0.4, 0.2],
    [0.3, 0.4],
  ] as const)
    await page.mouse.click(...(await on(x, y)));
  await page.keyboard.press('c');
  await cropBar.waitFor();
  await bar().waitFor({ state: 'detached' });
  await clearOfImage('[data-mode-bar="crop"]');
  assert.equal(await entries(), before + 1);
  // A tool while cropping: the crop is applied (its bar goes) and the tool is on.
  await page
    .getByRole('button', { name: /^Brush/ })
    .first()
    .click();
  await drawBar.waitFor();
  await cropBar.waitFor({ state: 'detached' });
  await clearOfImage('[data-mode-bar="draw"]');
  await shot('mode-bar-draw');
  // Picking a range (a luminance part, added): the tool is left; a tool again: picking stops.
  await page.getByRole('button', { name: 'Add a part' }).first().click();
  await page.getByRole('menuitem', { name: 'Luminance', exact: true }).click();
  await page.getByRole('button', { name: 'Pick the luminance from the image' }).click();
  await pickBar.waitFor();
  await drawBar.waitFor({ state: 'detached' });
  await clearOfImage('[data-mode-bar="pick"]');
  const brushOn = () =>
    page.getByRole('button', { name: 'Brush: paint a stroke' }).first().getAttribute('aria-pressed');
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Brush: paint a stroke"]')?.getAttribute('aria-pressed') === 'false',
    null,
    { timeout: 2000 },
  );
  assert.equal(await brushOn(), 'false');
  if (shots) await page.waitForTimeout(500);
  await shot('mode-bar-pick');
  await page
    .getByRole('button', { name: /^Brush/ })
    .first()
    .click();
  await drawBar.waitFor();
  await pickBar.waitFor({ state: 'detached' });
  // The bar's Done leaves the tool.
  await drawBar.getByRole('button', { name: 'Done' }).click();
  await drawBar.waitFor({ state: 'detached' });
});

test('a look at the before image (\\ held) keeps the path being drawn', async () => {
  await page.getByRole('button', { name: /^Path/ }).first().click();
  await page.mouse.click(...(await on(0.2, 0.6)));
  await page.mouse.click(...(await on(0.4, 0.6)));
  await page.keyboard.down('\\');
  await bar().waitFor({ state: 'detached' });
  await page.keyboard.up('\\');
  await bar().waitFor();
  assert.equal(await apply().isEnabled(), false);
  await page.mouse.click(...(await on(0.3, 0.8)));
  assert.equal(await apply().isEnabled(), true);
  await bar().getByRole('button', { name: 'Cancel' }).click();
  await bar().waitFor({ state: 'detached' });
});

test('a mask shape’s settings are in its row’s menu; the Add menu is beside the brush', async () => {
  const before = await entries();
  await page.getByRole('button', { name: 'Settings of part 1' }).click();
  const content = page.locator('[data-scope="popover"][data-part="content"]');
  const feather = content.getByRole('slider', { name: 'Feather' });
  await feather.focus();
  await page.keyboard.press('ArrowRight');
  await page.getByText('Exposure: mask shape feather').waitFor();
  assert.equal(await entries(), before + 1);
  await page.waitForTimeout(300);
  await shot('shape-settings');
  await page.keyboard.press('Escape');
  await content.waitFor({ state: 'hidden' });

  // Right after the brush, in the same group: ranges, and other modules' masks (nothing
  // before exposure has one to use).
  const tools = page.getByRole('button', { name: 'Brush: paint a stroke' }).first().locator('xpath=..');
  await tools.getByRole('button', { name: 'Add a part' }).click();
  await page.getByRole('menuitem', { name: 'Luminance', exact: true }).waitFor();
  await page.getByRole('menuitem', { name: 'No module before this one' }).waitFor();
  await page.waitForTimeout(300);
  await shot('mask-of-another-module');
  await page.keyboard.press('Escape');
});

test('folding a module takes its mask off the image, as folding its mask does', async () => {
  const overlay = page.locator('svg[data-shape-overlay]');
  await overlay.waitFor();
  const exposure = page.locator('aside [data-instance="exposure"]');
  await exposure.locator('button[aria-expanded="true"]').first().click();
  await overlay.waitFor({ state: 'detached' });
  // Unfolded again, nothing comes back on its own.
  await exposure.locator('button[aria-expanded="false"]').first().click();
  await page.waitForTimeout(300);
  assert.equal(await overlay.count(), 0);
});

test('cropping: handles whole over assessment’s frame; an edge’s middle, at a fixed ratio, keeps the crop centred, or grows it from the frame’s edge', async () => {
  const assessment = page.getByRole('button', { name: /Assessment/ });
  await assessment.click();
  await page.waitForTimeout(500);
  // The header's Crop unfolds Geometry, where the ratio is.
  await page.getByRole('button', { name: 'Crop', exact: true }).click();
  const cropBar = page.locator('[data-mode-bar="crop"]');
  await cropBar.waitFor();
  await page
    .locator('aside [data-instance="geometry"]')
    .getByRole('combobox', { name: 'Aspect', exact: true })
    .selectOption('1:1');
  const handle = (h: string) => page.locator(`[data-crop-handle="${h}"]`);
  await handle('s').waitFor();
  // Every handle is what's at its centre: nothing (the frame, a clip) is over it.
  for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const b = (await handle(h).boundingBox())!;
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-crop-handle'), [
      b.x + b.width / 2,
      b.y + b.height / 2,
    ] as const);
    assert.equal(hit, h, `the ${h} handle is covered`);
  }
  await shot('crop-assessment');
  const rect = async () => (await page.locator('[data-crop-rect]').boundingBox())!;
  const before = await rect();
  const s = (await handle('s').boundingBox())!;
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2 - 120, { steps: 5 });
  await page.mouse.up();
  const after = await rect();
  assert.ok(after.height < before.height - 100, 'the crop got shorter');
  // Narrower too, by as much on each side.
  assert.ok(after.width < before.width - 100, 'the crop got narrower');
  assert.ok(Math.abs(after.x + after.width / 2 - (before.x + before.width / 2)) < 1.5, 'the crop stays centred');
  assert.ok(Math.abs(after.y - before.y) < 1.5, 'the top edge stays');
  // Moved against the frame's left edge, the crop still grows from an edge's middle,
  // rightwards.
  const frame = (await page.locator('[data-crop-rect]').locator('..').boundingBox())!;
  await page.mouse.move(after.x + after.width / 2, after.y + after.height / 2);
  await page.mouse.down();
  await page.mouse.move(frame.x + after.width / 2 - 50, after.y + after.height / 2, { steps: 5 });
  await page.mouse.up();
  const leftmost = await rect();
  assert.ok(Math.abs(leftmost.x - frame.x) < 1.5, 'the crop is on the frame’s left edge');
  const s2 = (await handle('s').boundingBox())!;
  await page.mouse.move(s2.x + s2.width / 2, s2.y + s2.height / 2);
  await page.mouse.down();
  await page.mouse.move(s2.x + s2.width / 2, s2.y + s2.height / 2 + 80, { steps: 5 });
  await page.mouse.up();
  const grown = await rect();
  assert.ok(grown.height > leftmost.height + 60, 'the crop got taller');
  assert.ok(grown.width > leftmost.width + 60, 'the crop got wider');
  assert.ok(Math.abs(grown.x - frame.x) < 1.5, 'the left edge stays on the frame’s');
  await cropBar.getByRole('button', { name: 'Cancel' }).click();
  await cropBar.waitFor({ state: 'detached' });
  await assessment.click();
});
