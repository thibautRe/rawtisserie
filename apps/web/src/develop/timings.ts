import { gpuAllowed } from './gpu/allowed.ts';

/**
 * Where a frame's time goes, step by step, in the pipeline worker (roadmap 2.8 step 3:
 * measuring browsers and devices). Steps mark their end; each gets the time since the
 * last mark. Cheap enough to be always on: a dozen clock reads and a small object a
 * frame. The status bar's render time opens a report of the last frames
 * (`timingsReport`), phones included, where there's no console at hand.
 */
export type Timings = Record<string, number>;

let current: Timings | null = null;
let last = 0;

/** A frame starts (at `now`, `performance.now()`). */
export function startTimings(now: number) {
  current = {};
  last = now;
}

/** The step called `name` ends now: its time since the last mark (summed if it repeats). */
export function mark(name: string) {
  if (!current) return;
  const now = performance.now();
  current[name] = (current[name] ?? 0) + now - last;
  last = now;
}

/** The frame's steps, and none from now on until the next frame starts. */
export function takeTimings(): Timings | null {
  const t = current;
  current = null;
  return t;
}

/** A frame's steps, with what the page knows of it. */
export interface FrameTimings {
  steps: Timings;
  width: number;
  height: number;
  engine: string;
  /** How the GPU's colours were wrong, if they were (`gpu/check.ts`). */
  gpuFault: string | null;
  ms: number;
}

/** The last frames rendered for the edited image, for `timingsReport`. */
const recent: FrameTimings[] = [];
const KEPT = 120;

/** Keeps a frame for the report (each one once). */
export function recordFrame(frame: FrameTimings) {
  if (recent.at(-1) === frame) return;
  recent.push(frame);
  if (recent.length > KEPT) recent.shift();
}

/** The GPU's name as WebGL gives it (masked by some browsers). */
function gpuName(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'no WebGL 2';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return 'unknown';
  }
}

const median = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b);
  return v.length % 2 ? v[v.length >> 1]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
};

/** How the GPU's colours were wrong in the last frames, if they were (`gpu/check.ts`). */
export const recentGpuFault = () => recent.findLast((f) => f.gpuFault)?.gpuFault ?? null;

/**
 * What to paste into a conversation about this device's speed: the browser, screen and
 * GPU, and over the last frames each step's median and slowest time (ms).
 */
export function timingsReport(display: string): string {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const frames = recent.slice();
  const lines = [
    `browser: ${navigator.userAgent}`,
    `screen: ${screen.width}×${screen.height} at ${devicePixelRatio}x, ${navigator.hardwareConcurrency} cores` +
      (nav.deviceMemory ? `, ${nav.deviceMemory} GB` : ''),
    `gpu: ${gpuName()}, WebGPU ${'gpu' in navigator ? 'yes' : 'no'}`,
    `display: ${display}`,
  ];
  if (!frames.length) return [...lines, 'no frames yet'].join('\n');
  if (!gpuAllowed()) lines.push('gpu switched off');
  const fault = recentGpuFault();
  if (fault) lines.push(`gpu off, wrong colours: ${fault}`);
  const engines = new Map<string, number>();
  const sizes = new Map<string, number>();
  for (const f of frames) {
    engines.set(f.engine, (engines.get(f.engine) ?? 0) + 1);
    const size = `${f.width}×${f.height}`;
    sizes.set(size, (sizes.get(size) ?? 0) + 1);
  }
  const count = (m: Map<string, number>) => [...m].map(([k, n]) => `${k} ${n}`).join(', ');
  lines.push(`frames: ${frames.length} (${count(engines)}), sizes ${count(sizes)}`);
  const total = frames.map((f) => f.ms);
  lines.push(`total: median ${median(total).toFixed(1)}, max ${Math.max(...total).toFixed(1)}`);
  const names = [...new Set(frames.flatMap((f) => Object.keys(f.steps)))];
  for (const name of names) {
    const v = frames.map((f) => f.steps[name] ?? 0);
    if (Math.max(...v) < 0.05) continue;
    lines.push(`  ${name}: median ${median(v).toFixed(1)}, max ${Math.max(...v).toFixed(1)}`);
  }
  return lines.join('\n');
}

/** Copies `text`; the clipboard API needs a secure context (not a phone on `http://` to a LAN address). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    // The only way without a secure context.
    const done = document.execCommand('copy');
    area.remove();
    return done;
  }
}
