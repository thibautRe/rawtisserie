/**
 * The GPU diagnosis (`scripts/gpu-diagnosis.ts` makes its page, one file opened from disk):
 * finds which part of the point pass's shader a GPU gets wrong. Recipes through the app's
 * own GPU code, against the CPU's bytes; for those that come out wrong, which way of
 * writing it cures them, and the values of its statements that are off.
 */
import { CHECK_HEIGHT, CHECK_WIDTH } from '../../../src/develop/gpu/check.ts';
import type { Description } from '../../../src/develop/gpu/description.ts';
import { fragmentSource } from '../../../src/develop/gpu/shader.ts';
import { decode } from './file.ts';
import { BASICS, VARIANTS, finalLevels, probes } from './probes.ts';
import { type Chain, PROBE_PIXELS, Runner } from './run.ts';

declare global {
  interface Window {
    /** Set once it's done: how many recipes were wrong, and the report. */
    diagnosis?: { wrong: number; text: string };
  }
}

const lines: string[] = [];
const output = document.querySelector('pre')!;
const status = document.querySelector('#status')!;
const say = (line: string) => {
  lines.push(line);
  output.textContent = lines.join('\n');
};
/** Shows `text` and lets the page draw: each compilation may take seconds. */
const now = async (text: string) => {
  status.textContent = text;
  await new Promise((resolve) => setTimeout(resolve));
};
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 600);

/** Pixels more than `past` levels off, and the worst. */
function levels(got: Uint8Array, want: Uint8Array, past: number) {
  let [off, max] = [0, 0];
  for (let i = 0; i < got.length; i += 4) {
    const by = Math.max(...[0, 1, 2].map((k) => Math.abs(got[i + k]! - want[(i + k) % want.length]!)));
    if (by > past) off++;
    max = Math.max(max, by);
  }
  return { off, max, pixels: got.length / 4 };
}
const LEVELS = 6;
const told = (r: ReturnType<typeof levels>) =>
  r.off ? `WRONG: ${r.off} of ${r.pixels} pixels, by up to ${r.max}` : `right (${r.max} at most)`;

/** Pixels whose three values are off by more than rounding, with the worst as text. */
function values(got: Float32Array, want: Float32Array) {
  let [off, worst, example] = [0, 0, ''];
  for (let i = 0; i < PROBE_PIXELS; i++) {
    let by = 0;
    for (let k = 4 * i; k < 4 * i + 3; k++) {
      const [g, w] = [got[k]!, want[k]!];
      if (Object.is(g, w) || !Number.isFinite(w) || Math.abs(w) > 1e30) continue;
      const error = Math.abs(g - w) / Math.max(Math.abs(w), 1e-3);
      by = Math.max(by, Number.isFinite(error) ? error : 1e9);
    }
    if (by <= 5e-3) continue;
    off++;
    if (by <= worst) continue;
    worst = by;
    const text = (v: Float32Array) => Array.from(v.subarray(4 * i, 4 * i + 3), (x) => x.toPrecision(6)).join(', ');
    example = `${text(got)} for ${text(want)}`;
  }
  return { off, example };
}

/** The probes of a chain that's wrong: every statement whose value is off, in the source's order. */
async function probe(runner: Runner, c: Chain, seconds: number) {
  runner.frame(c);
  const all = probes(fragmentSource(JSON.parse(c.description) as Description));
  const used = all.map((p, i) => ({ ...p, i })).filter(({ i }) => c.probes[i]);
  const until = performance.now() + seconds * 1000;
  // The recipe's own steps first (`main`): they say which module to read.
  const ordered = [
    ...used.filter((p) => p.label.startsWith('main:')),
    ...used.filter((p) => !p.label.startsWith('main:')),
  ];
  let [ran, cured] = [0, 0];
  for (const p of ordered) {
    if (performance.now() > until) break;
    await now(`${c.name}: statement ${++ran} of ${ordered.length}`);
    const want = c.probes[p.i]!;
    try {
      const got = runner.probe(c, p.i, p.source);
      const { off, example } = values(got, want);
      let finals = 0;
      for (let i = 3; i < got.length; i += 4) {
        const [a, b] = [finalLevels(got[i]!), finalLevels(want[i]!)];
        if (a.some((v, k) => Math.abs(v - b[k]!) > LEVELS)) finals++;
      }
      if (finals <= PROBE_PIXELS * 0.02) cured++;
      const frame = `frame ${finals > PROBE_PIXELS * 0.02 ? 'wrong' : 'RIGHT with this probe in'}`;
      if (off > PROBE_PIXELS * 0.02) say(`    ${p.label}\n      ${off} of ${PROBE_PIXELS} off: ${example} (${frame})`);
    } catch (err) {
      say(`    ${p.label}\n      failed: ${message(err)}`);
    }
  }
  say(`    ${ran} of ${ordered.length} statements read; the frame came out right in ${cured} of their programs`);
}

/** What the browser compiled `c`'s shader to (HLSL on Windows), where it tells. */
function translated(c: Chain): string | null {
  const { gl } = new Runner();
  const debug = gl.getExtension('WEBGL_debug_shaders');
  if (!debug) return null;
  const shader = gl.createShader(gl.FRAGMENT_SHADER)!;
  gl.shaderSource(shader, fragmentSource(JSON.parse(c.description) as Description));
  gl.compileShader(shader);
  return debug.getTranslatedShaderSource(shader) || null;
}

async function diagnose() {
  // `#all`: every recipe examined, right or not; `#seconds=60`: how long statements are read.
  const options = new URLSearchParams(location.hash.slice(1));
  const everything = options.has('all');
  const seconds = Number(options.get('seconds') ?? 480);
  const { chains, basics } = await decode(document.querySelector('#reference')!.textContent.trim());
  const first = new Runner();
  const { gl } = first;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  say(`browser: ${navigator.userAgent}`);
  say(`gpu: ${gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)}`);
  say(`WebGL: ${gl.getParameter(gl.VERSION)}, ${gl.getParameter(gl.SHADING_LANGUAGE_VERSION)}`);

  say('\nSmall things on their own');
  first.frame(chains[0]!);
  for (const [i, [name]] of BASICS.entries()) {
    await now(name);
    try {
      const { off, example } = values(first.basic(i), basics[i]!);
      say(`  ${name}: ${off ? `WRONG: ${off} of ${PROBE_PIXELS} pixels, ${example}` : 'right'}`);
    } catch (err) {
      say(`  ${name}: failed: ${message(err)}`);
    }
  }

  say('\nRecipes, as the app renders them');
  const wrong: Chain[] = [];
  for (const c of chains) {
    await now(c.name);
    try {
      const start = performance.now();
      const frame = levels(first.frame(c), c.want, LEVELS);
      const ms = performance.now() - start;
      const shown = levels(first.presented(), c.want, LEVELS);
      // The size a window gives.
      const large = levels(first.frame(c, 24, 64), widened(c.want, 24), LEVELS);
      say(`  ${c.name}: ${told(frame)}; ${Math.round(ms)} ms`);
      say(`    shown on the page: ${told(shown)}`);
      say(`    ${CHECK_WIDTH * 24}×${CHECK_HEIGHT * 64}: ${told(large)}`);
      if ([frame, shown, large].some((r) => r.off > r.pixels * 0.02)) wrong.push(c);
    } catch (err) {
      say(`  ${c.name}: failed: ${message(err)}`);
      wrong.push(c);
    }
  }

  const examined = everything ? chains : wrong;
  for (const c of examined) {
    say(`\n${c.name}, written other ways`);
    for (const v of VARIANTS) {
      await now(`${c.name}: ${v.name}`);
      try {
        say(`  ${v.name}: ${told(levels(new Runner(v).frame(c), c.want, LEVELS))}`);
      } catch (err) {
        say(`  ${v.name}: failed: ${message(err)}`);
      }
    }
  }
  // Two say it: the same steps, filmic exactly and through its table, share their programs.
  const prober = new Runner();
  for (const c of examined.filter((c) => c.probes.length).slice(0, 2)) {
    say(`\n${c.name}, statements whose value is off`);
    await probe(prober, c, seconds);
  }
  const summary = wrong.length
    ? `${wrong.length} of ${chains.length} recipes are wrong here.`
    : 'Every recipe is right.';
  say(`\n${summary}`);
  const text = lines.join('\n');
  const source = examined[0] && translated(examined[0]);
  const full = source ? `${text}\n\n--- What the browser compiled "${examined[0]!.name}" to ---\n${source}\n` : text;
  window.diagnosis = { wrong: wrong.length, text: full };
  status.textContent = `Done. ${summary} Please save the report and send it.`;
  const save = document.querySelector('button')!;
  save.hidden = false;
  save.onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([full], { type: 'text/plain' }));
    a.download = 'gpu-report.txt';
    a.click();
  };
}

/** `want` with each row repeated `across` times (`Runner.frame`'s tiles). */
function widened(want: Uint8Array, across: number): Uint8Array {
  const row = CHECK_WIDTH * 4;
  const out = new Uint8Array(want.length * across);
  for (let y = 0; y < CHECK_HEIGHT; y++)
    for (let x = 0; x < across; x++) out.set(want.subarray(y * row, (y + 1) * row), (y * across + x) * row);
  return out;
}

diagnose().catch((err: unknown) => {
  say(`\nStopped: ${message(err)}`);
  status.textContent = 'It stopped. Please send what is below.';
  window.diagnosis = { wrong: -1, text: lines.join('\n') };
});
