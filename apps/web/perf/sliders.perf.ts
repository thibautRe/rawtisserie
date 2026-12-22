/**
 * How the developer feels while dragging a slider, measured in a real browser on the
 * production build of the public `/develop` page.
 *
 *   npm run test:perf -w @rawtisserie/web
 *
 * Reports, per scenario: UI frame intervals, how busy the main thread is, the time from
 * a pointer event to the slider showing it, and how often and how fast the image
 * updates. Fails when a budget is exceeded. Scenarios run in order on one photo and each
 * leaves its edit on, so later ones render more modules. PERF_RAW picks the file
 * (default: the golden Sony ARW, see scripts/fetch-golden-raws.sh), PERF_CPU_THROTTLE
 * slows the CPU down (default 1; budgets then don't apply), PERF_JSON writes the results
 * to a file, PERF_NO_BUDGETS only reports, PERF_GPU=off renders without the GPU
 * (roadmap 2.8: the pool and the developer alone), WEBGPU=gpu lets Chromium use the
 * machine's GPU for WebGPU (the spatial stages; without it headless Chromium has none),
 * PERF_TRACE=regex traces the drags of
 * the scenarios it matches and prints the main thread's busiest events (self time),
 * PERF_PROFILE=regex profiles their JavaScript on an unminified build (busiest functions).
 */
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type CDPSession, type Page, chromium } from 'playwright';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const raw =
  process.env.PERF_RAW ??
  fileURLToPath(new URL('../../../crates/pipeline/tests/golden/raws/sony-ilce-7m3.arw', import.meta.url));
const throttle = Number(process.env.PERF_CPU_THROTTLE ?? 1);
const DRAG_MS = 4000;
/** How often the mouse reports a position; the browser coalesces these per frame. */
const MOUSE_INTERVAL_MS = 8;

interface Scenario {
  name: string;
  /** Matches the start of the slider's text. */
  slider: RegExp;
  /** Image updates per second, which depend on the machine: set low enough to only catch regressions. */
  minImageFps: number;
  /** The module to unfold first, when it's folded by default (off and unchanged). */
  module?: string;
  /** What to do before, in the page as the scenarios before it left it. */
  setup?: (page: Page) => Promise<void>;
}

/** Tones on, preserving detail: its statistics are planes measured on its input. */
async function tonesPreservingDetail(page: Page) {
  const header = page.locator('button[aria-expanded]').filter({ hasText: /^Tones/ });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  const enable = page.getByRole('switch', { name: 'Enable Tones' }).or(page.getByLabel('Enable Tones'));
  if (!(await enable.first().isChecked())) await enable.first().click({ force: true });
  const detail = page.getByText('Preserve detail', { exact: true });
  await detail.scrollIntoViewIfNeeded();
  await detail.click();
  await page.waitForTimeout(1500);
}

/** The UI must stay smooth whatever the image is doing. */
const BUDGET = { minUiFps: 55, maxFrameP95: 25, maxInputP95: 40, maxMainBusy: 50 };

const SCENARIOS: Scenario[] = [
  { name: 'exposure (point pass)', slider: /^Exposure/, minImageFps: 15 },
  {
    // An earlier point module changes the tone curve's input: its planes are made again.
    name: 'saturation under tones preserving detail',
    // Colour balance's Saturation › Global, the first Global shown.
    slider: /^Global/,
    minImageFps: 10,
    setup: tonesPreservingDetail,
  },
  { name: 'filmic contrast (LUT rebuild)', slider: /^Contrast/, minImageFps: 10 },
  { name: 'primaries hue (3D table)', slider: /^Hue[^ ]/, minImageFps: 7, module: 'Color primaries' },
  { name: 'glow softness (spatial)', slider: /^Threshold softness/, minImageFps: 8, module: 'Glow' },
  { name: 'equalizer mix (spatial)', slider: /^Mix/, minImageFps: 8, module: 'Contrast equalizer' },
  { name: 'diffuse 1st order (spatial)', slider: /^1st order/, minImageFps: 4, module: 'Diffuse or sharpen' },
  // Zoomed in, where sharpening is judged: renders of the region shown.
  { name: '100 %: glow softness', slider: /^Threshold softness/, minImageFps: 4, module: 'Glow', setup: zoomIn },
  { name: '100 %: diffuse 1st order', slider: /^1st order/, minImageFps: 2, module: 'Diffuse or sharpen' },
  // Grain switched on first (and left on): with a GPU, spatial drags under it still
  // render full size. (A drag that switches a spatial module on zoomed in changes the
  // padded region: it stays a draft until released.)
  {
    name: '100 %: grain filling',
    slider: /^Filling/,
    minImageFps: 1,
    module: 'Film grain',
    setup: switchOn('Film grain'),
  },
  { name: '100 %: diffuse, under grain', slider: /^1st order/, minImageFps: 1, module: 'Diffuse or sharpen' },
  { name: 'straighten (geometry)', slider: /^Straighten/, minImageFps: 4, module: 'Geometry', setup: zoomOut },
  // A mask feathered whole is measured on its instance's input, the point modules
  // before it: with a GPU there, without one over the whole render on the CPU.
  {
    name: 'exposure over a feathered range mask',
    slider: /^Exposure/,
    minImageFps: 10,
    setup: featheredRangeMask,
  },
];

/** A colour balance masked to a blue range, feathered along edges, pasted (appended). */
async function featheredRangeMask(page: Page) {
  await page.evaluate(() => {
    const blue = { kind: 'blue', range: [0.9, 1.4, 2.3, 2.8], op: 'intersection', invert: false, opacity: 1 };
    const mask = { enabled: true, parts: [blue], feather: 60, edgeAware: true };
    const module = {
      label: null,
      enabled: true,
      kind: 'colorBalance',
      mode: 'append',
      params: { brilliance: [-0.5, 0, 0] },
      mask,
    };
    const payload = { version: 9, modules: [module] };
    sessionStorage.setItem('edit.clipboard', JSON.stringify({ payload, source: 'perf', copiedAt: Date.now() }));
  });
  await page.locator('canvas[data-image="edited"]').click();
  await page.keyboard.press('ControlOrMeta+V');
  await page.waitForTimeout(3000);
}

/** 100 % on the image's centre (a double click), and its render settled. */
async function zoomIn(page: Page) {
  const box = (await page.locator('canvas[data-image="edited"]').boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(3000);
}

/** Switches a module on by its header's switch, and lets the render settle. */
function switchOn(title: string) {
  return async (page: Page) => {
    await page.getByRole('checkbox', { name: `Enable ${title}` }).check({ force: true });
    await page.waitForTimeout(3000);
  };
}

/** Back to fit (a double click again). */
async function zoomOut(page: Page) {
  await zoomIn(page);
}

/** Runs in the page before any app code, so the app itself needs no instrumentation. */
function instrument() {
  const log = {
    frames: [] as number[],
    longTasks: [] as number[],
    inputLatency: [] as number[],
    renders: [] as {
      rtt: number;
      workerMs: number;
      width: number;
      height: number;
      timings: Record<string, number> | null;
    }[],
    paints: 0,
  };
  (window as unknown as { __perf: typeof log }).__perf = log;

  const frame = (t: number) => {
    log.frames.push(t);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) log.longTasks.push(e.duration);
  }).observe({ type: 'longtask', buffered: false });

  // Worker round trips.
  const NativeWorker = window.Worker;
  const sent = new Map<number, number>();
  window.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', (e: MessageEvent) => {
        if (e.data?.type !== 'rendered') return;
        const t0 = sent.get(e.data.id);
        if (t0 !== undefined)
          log.renders.push({
            rtt: performance.now() - t0,
            workerMs: e.data.ms,
            width: e.data.width,
            height: e.data.height,
            timings: e.data.timings,
          });
        sent.delete(e.data.id);
      });
    }
    override postMessage(message: unknown, options?: unknown) {
      const m = message as { type?: string; id: number };
      if (m?.type === 'render') sent.set(m.id, performance.now());
      super.postMessage(message, options as Transferable[]);
    }
  };

  // Image updates reaching the canvas (not the scope's, which follows each of them).
  const count = <T extends object>(proto: T, name: keyof T) => {
    const original = proto[name] as (...args: unknown[]) => unknown;
    (proto[name] as unknown) = function (this: { canvas?: unknown }, ...args: unknown[]) {
      if (!(this.canvas instanceof HTMLCanvasElement && 'scopeView' in this.canvas.dataset)) log.paints++;
      return original.apply(this, args);
    };
  };
  count(CanvasRenderingContext2D.prototype, 'putImageData');
  count(CanvasRenderingContext2D.prototype, 'drawImage');
  count(ImageBitmapRenderingContext.prototype, 'transferFromImageBitmap');

  // Pointer event → the slider's DOM shows the new value, up to the next frame.
  let pending: number | null = null;
  window.addEventListener('pointermove', (e) => (pending ??= e.timeStamp), { capture: true, passive: true });
  new MutationObserver(() => {
    const start = pending;
    if (start === null) return;
    pending = null;
    requestAnimationFrame(() => log.inputLatency.push(performance.now() - start));
  }).observe(document, { subtree: true, characterData: true, childList: true, attributeFilter: ['style'] });
}

const quantile = (values: number[], q: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
};
const round = (v: number) => Math.round(v * 10) / 10;

/** Main-thread task time so far, in ms. */
async function taskTime(cdp: CDPSession) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return metrics.find((m: { name: string }) => m.name === 'TaskDuration')!.value * 1000;
}

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: { name?: string };
}

async function startTrace(cdp: CDPSession) {
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline,v8,blink,cc,disabled-by-default-devtools.timeline',
    transferMode: 'ReportEvents',
  });
}

async function endTrace(cdp: CDPSession): Promise<TraceEvent[]> {
  const events: TraceEvent[] = [];
  const onData = (e: { value: object[] }) => events.push(...(e.value as TraceEvent[]));
  cdp.on('Tracing.dataCollected', onData);
  const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', onData);
  return events;
}

/** Self time per event name on the renderer's main thread, busiest first. */
function printTrace(name: string, events: TraceEvent[], elapsedMs: number) {
  const main = events.find((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain');
  if (!main) return console.log(`${name}: no main thread in the trace`);
  const spans = events
    .filter((e) => e.pid === main.pid && e.tid === main.tid && e.ph === 'X' && e.dur)
    .sort((a, b) => a.ts - b.ts || b.dur! - a.dur!);
  const self = new Map<string, number>();
  const stack: { end: number; name: string; children: number; dur: number }[] = [];
  const close = (until: number) => {
    while (stack.length && stack.at(-1)!.end <= until) {
      const s = stack.pop()!;
      self.set(s.name, (self.get(s.name) ?? 0) + s.dur - s.children);
    }
  };
  for (const e of spans) {
    close(e.ts);
    if (stack.length) stack.at(-1)!.children += e.dur!;
    stack.push({ end: e.ts + e.dur!, name: e.name, children: 0, dur: e.dur! });
  }
  close(Infinity);
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 15);
  console.log(`\n${name}: main thread self time, ${Math.round(elapsedMs)} ms of dragging`);
  for (const [event, us] of top) console.log(`  ${(us / 1000).toFixed(1).padStart(8)} ms  ${event}`);
}

interface Profile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
  samples?: number[];
  timeDeltas?: number[];
}

/** Self time per function (with its file and line), busiest first. */
function printProfile(name: string, profile: Profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
  const self = new Map<string, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  samples.forEach((id, i) => {
    const f = byId.get(id)!;
    const file = f.url.split('/').pop() || '(native)';
    const key = `${f.functionName || '(anonymous)'} ${file}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (deltas[i + 1] ?? 0));
  });
  const top = [...self]
    .filter(([k]) => !k.startsWith('(idle)'))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25);
  console.log(`\n${name}: JavaScript self time`);
  for (const [fn, us] of top) console.log(`  ${(us / 1000).toFixed(1).padStart(8)} ms  ${fn}`);
}

async function drag(page: Page, cdp: CDPSession, scenario: Scenario) {
  await scenario.setup?.(page);
  if (scenario.module) {
    const header = page.locator('button[aria-expanded]').filter({ hasText: new RegExp(`^${scenario.module}`) });
    if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  }
  const slider = page
    .locator('[data-scope="slider"][data-part="root"]')
    .filter({ hasText: scenario.slider, visible: true })
    .first();
  await slider.scrollIntoViewIfNeeded();
  const control = slider.locator('[data-part="control"]');
  const box = (await control.boundingBox())!;
  const y = box.y + box.height / 2;
  const at = (x: number) => box.x + box.width * (0.25 + 0.5 * x);

  await page.mouse.move(at(0), y);
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const p = (window as never as { __perf: Record<string, unknown[] | number> }).__perf;
    p.frames = [];
    p.longTasks = [];
    p.inputLatency = [];
    p.renders = [];
    p.paints = 0;
  });

  const tracing = !!process.env.PERF_TRACE && new RegExp(process.env.PERF_TRACE).test(scenario.name);
  if (tracing) await startTrace(cdp);
  const profiling = !!process.env.PERF_PROFILE && new RegExp(process.env.PERF_PROFILE).test(scenario.name);
  if (profiling) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    await cdp.send('Profiler.start');
  }
  const busyBefore = await taskTime(cdp);
  // Fire on a fixed schedule without waiting for the page, as a real mouse does.
  const started = performance.now();
  const sends: Promise<void>[] = [];
  for (;;) {
    const t = performance.now() - started;
    if (t >= DRAG_MS) break;
    const phase = (t / DRAG_MS) * 4; // two sweeps there and back
    const x = Math.abs(((phase + 1) % 2) - 1);
    sends.push(page.mouse.move(at(1 - x), y));
    await new Promise((r) => setTimeout(r, MOUSE_INTERVAL_MS));
  }
  await Promise.all(sends);
  const busy = (await taskTime(cdp)) - busyBefore;
  const elapsed = performance.now() - started;
  if (tracing) printTrace(scenario.name, await endTrace(cdp), elapsed);
  if (profiling) printProfile(scenario.name, (await cdp.send('Profiler.stop')).profile);

  const log = (await page.evaluate(() => (window as never as { __perf: unknown }).__perf)) as {
    frames: number[];
    longTasks: number[];
    inputLatency: number[];
    renders: {
      rtt: number;
      workerMs: number;
      width: number;
      height: number;
      timings: Record<string, number> | null;
    }[];
    paints: number;
  };
  await page.mouse.up();
  await page.waitForTimeout(800);

  const intervals = log.frames.slice(1).map((t, i) => t - log.frames[i]!);
  const span = (log.frames.at(-1)! - log.frames[0]!) / 1000;
  return {
    name: scenario.name,
    uiFps: round(intervals.length / span),
    frameP50: round(quantile(intervals, 0.5)),
    frameP95: round(quantile(intervals, 0.95)),
    frameMax: round(Math.max(...intervals)),
    mainBusy: round((busy / elapsed) * 100),
    longTasks: log.longTasks.length,
    inputP50: round(quantile(log.inputLatency, 0.5)),
    inputP95: round(quantile(log.inputLatency, 0.95)),
    imageFps: round(log.paints / span),
    workerP50: round(
      quantile(
        log.renders.map((r) => r.workerMs),
        0.5,
      ),
    ),
    rttP50: round(
      quantile(
        log.renders.map((r) => r.rtt),
        0.5,
      ),
    ),
    rttP95: round(
      quantile(
        log.renders.map((r) => r.rtt),
        0.95,
      ),
    ),
    minImageFps: scenario.minImageFps,
    // The drag's renders by size: drafts are the smaller ones.
    sizes: sizes(log.renders),
    // The worker's slowest steps (`develop/timings.ts`), medians in ms.
    steps: slowestSteps(log.renders.map((r) => r.timings ?? {})),
  };
}

/** The steps by their median time, the slowest first (those over 0.5 ms). */
function slowestSteps(timings: Record<string, number>[]) {
  const names = [...new Set(timings.flatMap((t) => Object.keys(t)))];
  return names
    .map(
      (name) =>
        [
          name,
          quantile(
            timings.map((t) => t[name] ?? 0),
            0.5,
          ),
        ] as const,
    )
    .filter(([, ms]) => ms > 0.5)
    .sort((a, b) => b[1] - a[1])
    .map(([name, ms]) => `${name} ${round(ms)}`)
    .join(', ');
}

/** How many renders were of each size, largest first. */
function sizes(renders: { width: number; height: number }[]) {
  const counts = new Map<string, { n: number; area: number }>();
  for (const r of renders) {
    const key = `${r.width}×${r.height}`;
    const c = counts.get(key) ?? { n: 0, area: r.width * r.height };
    c.n++;
    counts.set(key, c);
  }
  return [...counts]
    .sort((a, b) => b[1].area - a[1].area)
    .map(([k, c]) => `${k} ${c.n}`)
    .join(', ');
}

if (!existsSync(raw)) {
  console.error(`No RAW file at ${raw}: run ./scripts/fetch-golden-raws.sh or set PERF_RAW.`);
  process.exit(1);
}

await build({ root, logLevel: 'warn', ...(process.env.PERF_PROFILE && { build: { minify: false } }) });
const server = await preview({ root, logLevel: 'warn', preview: { port: 4179, strictPort: true } });
const browser = await chromium.launch({
  channel: 'chromium',
  args: process.env.WEBGPU === 'gpu' ? ['--enable-unsafe-webgpu'] : [],
});
const results: Awaited<ReturnType<typeof drag>>[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.route('**/api/**', (route) => route.fulfill({ status: 401, json: { error: 'unauthenticated' } }));
  await page.addInitScript(instrument);
  if (process.env.PERF_GPU === 'off') await page.addInitScript(() => localStorage.setItem('gpu', 'off'));
  await page.goto('http://localhost:4179/develop');
  await page.locator('input[type="file"]').setInputFiles(raw);
  await page.locator('canvas[data-image="edited"]').waitFor({ timeout: 120_000 });
  await page.waitForTimeout(1500);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  for (const s of SCENARIOS) results.push(await drag(page, cdp, s));
} finally {
  await browser.close();
  await server.close();
}

console.table(results);
if (process.env.PERF_JSON) writeFileSync(process.env.PERF_JSON, JSON.stringify(results, null, 2));

if (throttle === 1 && !process.env.PERF_NO_BUDGETS) {
  const failures = results.flatMap((r) => {
    const checks: [string, boolean][] = [
      [`UI ${r.uiFps} fps < ${BUDGET.minUiFps}`, r.uiFps < BUDGET.minUiFps],
      [`frame p95 ${r.frameP95} ms > ${BUDGET.maxFrameP95}`, r.frameP95 > BUDGET.maxFrameP95],
      [`input p95 ${r.inputP95} ms > ${BUDGET.maxInputP95}`, r.inputP95 > BUDGET.maxInputP95],
      [`main thread ${r.mainBusy} % busy > ${BUDGET.maxMainBusy}`, r.mainBusy > BUDGET.maxMainBusy],
      [`image ${r.imageFps} fps < ${r.minImageFps}`, r.imageFps < r.minImageFps],
    ];
    return checks.filter(([, failed]) => failed).map(([message]) => `${r.name}: ${message}`);
  });
  for (const f of failures) console.error(`over budget: ${f}`);
  if (failures.length) process.exit(1);
  console.log('All within budget.');
}
