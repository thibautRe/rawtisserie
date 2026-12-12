/**
 * The spotlight (roadmap 2.6, a prototype) in a real browser, on the production build of
 * the public `/develop` page: Ctrl+Space, a few letters, and the mouse drives a slider.
 *
 *   npm run test:spotlight -w @rawtisserie/web
 *
 * Tests share one page, in order. PERF_RAW picks the file (default: the golden Sony ARW);
 * SPOTLIGHT_SHOTS=dir saves screenshots.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { type PreviewServer, build, preview } from 'vite';
import { EDIT_PARAMS_VERSION, MODULE_KINDS, type ModuleKind, defaultModuleParams } from '@rawtisserie/pipeline';
import { MODULE_TITLES } from '../src/develop/changes.ts';
import { SPOTLIGHT_SLIDERS, SPOTLIGHT_VIEWS } from '../src/develop/panelCatalog.ts';
import { type SpotlightSlider, type SpotlightView, buildEntries } from '../src/develop/spotlight.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const shots = process.env.SPOTLIGHT_SHOTS;
const PORT = 4184;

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
const spotlight = () => page.locator('[data-spotlight]');
/** The modules the panel shows. */
const shownModules = () =>
  page.locator('aside [data-instance]').evaluateAll((els) => els.map((e) => e.querySelector('h2')?.textContent));
/** Where a module's block is on screen. */
const topOf = (id: string) =>
  page.evaluate((id) => document.querySelector(`[data-instance="${id}"]`)!.getBoundingClientRect().top, id);
/** The id of the module showing `title`. */
const idOf = (title: string) =>
  page
    .locator('aside [data-instance]')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    .first()
    .getAttribute('data-instance');
/** What has the focus: a slider's label, or a tab's text. */
const focused = () =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const slider = el.closest('[data-scope="slider"][data-part="root"]');
    if (slider) return `slider ${slider.querySelector('[data-part="label"]')?.textContent}`;
    return `${el.getAttribute('role') ?? el.tagName.toLowerCase()} ${el.textContent?.trim()}`;
  });
const asideScroll = () => page.evaluate(() => document.querySelector('[data-instance]')!.closest('aside')!.scrollTop);
const spaceAbove = () =>
  page.evaluate(
    () => Number.parseFloat(document.querySelector<HTMLElement>('[data-space="above"]')!.style.height) || 0,
  );

async function open(query: string) {
  await page.keyboard.press('Control+Space');
  await spotlight().waitFor();
  await page.keyboard.type(query);
  await page.waitForTimeout(300);
}

/** Enter, checking the module stays where it is on screen. */
async function enter(title: string) {
  const id = (await idOf(title))!;
  const before = await topOf(id);
  await page.keyboard.press('Enter');
  await spotlight().waitFor({ state: 'detached' });
  assert.ok((await shownModules()).length > 3, 'the whole panel is back');
  const after = await topOf(id);
  assert.ok(Math.abs(after - before) < 1, `${title} moved from ${before} to ${after}`);
  return id;
}

test('filcon: filmic alone, then Enter focuses its contrast in place; the arrows move it', async () => {
  await open('filcon');
  assert.deepEqual(await shownModules(), ['Filmic']);
  await shot('filcon');
  await enter('Filmic');
  assert.equal(await focused(), 'slider Contrast');
  await page.keyboard.press('ArrowRight');
  await page
    .getByText(/^Filmic: contrast/)
    .first()
    .waitFor();
  // The pointer is never taken.
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);
});

test('cbm and ccmix: the mixer tabs, shown and focused', async () => {
  await open('cbm');
  assert.deepEqual(await shownModules(), ['Color balance']);
  await enter('Color balance');
  assert.equal(await focused(), 'tab Mixer');
  assert.equal(await page.locator(':focus').getAttribute('aria-selected'), 'true');

  await open('ccmix');
  assert.deepEqual(await shownModules(), ['Color calibration']);
  await shot('ccmix');
  await enter('Color calibration');
  assert.equal(await focused(), 'tab Mixer');
  assert.equal(await page.locator(':focus').getAttribute('aria-selected'), 'true');
});

test('temp: a temperature slider without naming its module', async () => {
  // Back to the light tab, where calibration's temperature is.
  await open('ccwb');
  await page.keyboard.press('Enter');
  await open('temp');
  assert.match((await spotlight().getByRole('option').first().textContent())!, /Color calibration.*Temperature/);
  await enter('Color calibration');
  assert.equal(await focused(), 'slider Temperature');
});

test('the first module keeps its place with space above, which goes once scrolled away', async () => {
  await open('exp');
  assert.deepEqual(await shownModules(), ['Exposure']);
  const id = await enter('Exposure');
  assert.equal(await focused(), 'slider Exposure');
  const space = await spaceAbove();
  assert.ok(space > 20, `space above ${space}`);
  // Scrolled past it: gone, and nothing moves.
  const top = await topOf(id);
  await page.evaluate((by) => document.querySelector('[data-instance]')!.closest('aside')!.scrollBy(0, by), space + 40);
  await page.waitForTimeout(200);
  assert.equal(await spaceAbove(), 0);
  assert.ok(Math.abs((await topOf(id)) - (top - space - 40)) < 1);
});

test('Esc: back to where the panel was, nothing focused there; another match with the arrows', async () => {
  const scroll = await asideScroll();
  await open('co');
  const first = await shownModules();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  assert.notDeepEqual(await shownModules(), first);
  await page.keyboard.press('Escape');
  await spotlight().waitFor({ state: 'detached' });
  assert.equal(await asideScroll(), scroll);
  await open('zzz');
  assert.ok(await spotlight().getByText('Nothing matches').isVisible());
  await page.keyboard.press('Escape');
});

test('lift: a preset, previewed with the panel left as it is; Esc leaves it, Enter applies it and scrolls to it', async () => {
  const applied = page.getByText(/^Tones: preset Lift shadows/);
  await open('');
  // As the spotlight shows it with nothing typed.
  const modules = await shownModules();
  await page.keyboard.type('lift');
  await page.waitForTimeout(300);
  const option = spotlight().getByRole('option').first();
  assert.match((await option.textContent())!, /Tones › Lift shadows/);
  assert.equal(await option.getByLabel('Preset').count(), 1);
  assert.deepEqual(await shownModules(), modules);
  await shot('lift');
  await page.keyboard.press('Escape');
  await spotlight().waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await applied.count(), 0);

  // Tones out of sight: the panel scrolled to its end.
  await page.evaluate(() => {
    const aside = document.querySelector('[data-instance]')!.closest('aside')!;
    aside.scrollTop = aside.scrollHeight;
  });
  const tones = (await idOf('Tones'))!;
  await open('lift');
  await page.keyboard.press('Enter');
  await spotlight().waitFor({ state: 'detached' });
  await applied.first().waitFor({ timeout: 30_000 });
  assert.equal(await applied.count(), 1);
  // Then scrolled to.
  await page.waitForFunction((id) => {
    const block = document.querySelector(`[data-instance="${id}"]`)!.getBoundingClientRect();
    const aside = block && document.querySelector('[data-instance]')!.closest('aside')!.getBoundingClientRect();
    return block.top >= aside.top - 1 && block.top < aside.bottom - 40;
  }, tones);
});

test('every slider of the catalogue is where it says: the spotlight focuses each one', async () => {
  const modules = MODULE_KINDS.map((kind: ModuleKind) => ({ id: kind, kind, title: MODULE_TITLES[kind] }));
  const entries = buildEntries(
    modules,
    SPOTLIGHT_VIEWS as Record<string, SpotlightView[]>,
    SPOTLIGHT_SLIDERS as Record<string, SpotlightSlider[]>,
    new Map(),
  );
  const conditional = new Set(
    Object.entries(SPOTLIGHT_SLIDERS).flatMap(([kind, list]) =>
      list!.filter((s) => s.conditional).map((s) => `${kind}:${s.label}`),
    ),
  );
  const shown = new Set(
    await page.locator('aside [data-instance]').evaluateAll((els) => els.map((e) => e.getAttribute('data-instance'))),
  );
  const wrong: string[] = [];
  let checked = 0;
  for (const e of entries) {
    if (!e.module || !e.control || conditional.has(`${e.module.kind}:${e.control.label}`)) continue;
    // Modules this photo doesn't have (instances have their own ids: the kind's title finds them).
    if (!shown.has(e.module.kind) && !(await idOf(e.module.title))) continue;
    await page.keyboard.press('Control+Space');
    await spotlight().waitFor();
    await page.keyboard.insertText(e.words.join(''));
    await page.waitForTimeout(120);
    await page.keyboard.press('Enter');
    await spotlight().waitFor({ state: 'detached' });
    const got = await page.evaluate(() => {
      const root = document.activeElement?.closest('[data-scope="slider"][data-part="root"]');
      if (!root) return null;
      const label = root.querySelector('[data-part="label"]')?.textContent ?? '';
      const block = root.closest('[data-instance]')!;
      const same = [...block.querySelectorAll('[data-scope="slider"][data-part="root"]')].filter(
        (r) => r.querySelector('[data-part="label"]')?.textContent === label,
      );
      return { label: label.replace(/ \(.*\)$/, ''), nth: same.indexOf(root) };
    });
    checked++;
    const want = { label: e.control.label, nth: e.control.nth };
    if (JSON.stringify(got) !== JSON.stringify(want))
      wrong.push(`${e.words.join(' ')}: focused ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  }
  assert.ok(checked > 80, `only ${checked} sliders checked`);
  assert.deepEqual(wrong, []);
});

test('Ctrl/⌘+P and Ctrl/⌘+K open it too, and the browser doesn’t print', async () => {
  for (const key of ['ControlOrMeta+KeyP', 'ControlOrMeta+KeyK']) {
    await page.keyboard.press(key);
    await spotlight().waitFor();
    await page.keyboard.press('Escape');
    await spotlight().waitFor({ state: 'detached' });
  }
});

test('Ctrl+Space from a focused menu button: the query has the focus, and the button does nothing', async () => {
  // A menu's trigger, as Styles is (the public developer has none).
  await page.getByRole('button', { name: 'Compare options' }).focus();
  await page.keyboard.press('Control+Space');
  await spotlight().waitFor();
  await page.keyboard.type('filcon');
  assert.equal(await spotlight().getByRole('textbox').inputValue(), 'filcon');
  assert.equal(await page.getByRole('menu').count(), 0);
  // Again while open: back in the query.
  await page.getByRole('button', { name: 'Compare', exact: true }).focus();
  await page.keyboard.press('Control+Space');
  await page.keyboard.type('x');
  assert.equal(await spotlight().getByRole('textbox').inputValue(), 'filconx');
  await page.keyboard.press('Escape');
  await spotlight().waitFor({ state: 'detached' });

  // A plain button (which acts on Space's release) isn't pressed either.
  const compare = page.getByRole('button', { name: 'Compare', exact: true });
  const pressed = await compare.getAttribute('aria-pressed');
  await compare.focus();
  await page.keyboard.press('Control+Space');
  await spotlight().waitFor();
  await page.keyboard.type('exp');
  assert.equal(await spotlight().getByRole('textbox').inputValue(), 'exp');
  assert.equal(await compare.getAttribute('aria-pressed'), pressed);
  await page.keyboard.press('Escape');
  await spotlight().waitFor({ state: 'detached' });
});

test('a style that adds an instance: previewing it changes neither the panel nor the matches', async () => {
  // Signed in, with a style of one exposure instance appended, named as its module would be.
  const own = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  own.on('pageerror', (e) => assert.fail(`page error: ${e.message}`));
  const style = {
    id: 'style-1',
    name: 'Vignette edge',
    builtIn: false,
    type: 'style',
    moduleKind: null,
    payload: {
      version: EDIT_PARAMS_VERSION,
      modules: [
        {
          kind: 'exposure',
          label: 'Vignette edge',
          enabled: true,
          mode: 'append',
          params: { ...defaultModuleParams.exposure, ev: -1 },
        },
      ],
    },
  };
  await own.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me')
      return route.fulfill({ json: { user: { id: 'u', email: 'a@b.c', displayName: 'A' } } });
    if (path === '/api/presets') return route.fulfill({ json: { presets: [style] } });
    return route.fulfill({ status: 401, json: { error: 'unauthenticated' } });
  });
  await own.goto(`http://localhost:${PORT}/develop`);
  await own.locator('input[type="file"]').setInputFiles(raw);
  await own.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  await own.getByRole('button', { name: 'History', exact: true }).click();
  await own.waitForTimeout(1500);
  const blocks = () => own.locator('aside [data-instance]').count();
  const before = await blocks();
  await own.keyboard.press('Control+Space');
  await own.locator('[data-spotlight]').waitFor();
  await own.keyboard.type('vigned');
  const options = () => own.locator('[data-spotlight] [role="option"]').allTextContents();
  await own.waitForTimeout(150);
  const listed = await options();
  assert.match(listed[0]!, /^Vignette edge/);
  // Previewed: its instance is in the panel, which is whole, and the matches are the same.
  await own.waitForFunction((n) => document.querySelectorAll('aside [data-instance]').length === n + 1, before);
  await own.waitForTimeout(300);
  assert.deepEqual(await options(), listed);
  // Nothing of the previewed instance ("Exposure (Vignette edge)") among them.
  assert.deepEqual(
    listed.filter((o) => o.includes('(Vignette edge)')),
    [],
  );
  await own.keyboard.press('Enter');
  await own
    .getByText(/^Style: Vignette edge/)
    .first()
    .waitFor({ timeout: 30_000 });
  assert.equal(await blocks(), before + 1);
  await own.close();
});

test('geometry guides and crop: a header button, and its folded module unfolds', async () => {
  for (const [query, button] of [
    ['geoguides', 'Guides'],
    ['geocrop', 'Crop'],
  ] as const) {
    const geometry = page.locator('aside [data-instance="geometry"]');
    // Folded first, as by default.
    if (!(await geometry.getAttribute('data-collapsed')))
      await geometry.locator('button[aria-expanded="true"]').click();
    await geometry.and(page.locator('[data-collapsed]')).waitFor();
    await open(query);
    await page.keyboard.press('Enter');
    await spotlight().waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), button);
    await geometry.and(page.locator(':not([data-collapsed])')).waitFor();
  }
});

test('Fix verticals, found only here: Geometry’s guides detected and fitted vertically, in one entry', async () => {
  await page.keyboard.press('Control+Space');
  await page.keyboard.type('fixv');
  const option = spotlight().getByRole('option').first();
  await option.getByText('Geometry › Fix verticals').waitFor();
  await option.getByLabel('Action').waitFor();
  await page.keyboard.press('Enter');
  await spotlight().waitFor({ state: 'detached' });
  // The golden photo has verticals: the fit is committed as Geometry's Fit Vertical's is.
  await page
    .getByText(/^Perspective \(vertical\)/)
    .first()
    .waitFor({ timeout: 30_000 });
  await shot('fix-verticals');
});
