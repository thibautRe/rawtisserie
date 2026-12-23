/**
 * Makes the GPU diagnosis (`perf/gpu/diagnosis/`): one HTML file to open on a computer whose
 * GPU renders the developer's colours wrong, in any browser, without a server.
 *
 *   node scripts/gpu-diagnosis.ts out.html [photo recipe.json]
 *
 * `photo` (a RAW file or its fast copy) and `recipe.json` (`EditParams`) add the photo
 * reported, first; the page holds what the recipe compiles to, not the photo. Needs
 * `npm run build:wasm`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EditParams } from '@rawtisserie/pipeline';
import { chromium } from 'playwright';
import { build, createServer } from 'vite';
import { decode, encode } from '../perf/gpu/diagnosis/file.ts';

/** Browsers capturing side by side (one's pages share its GPU process): each probe compiles a program. */
const PAGES = 4;

const [out, photo, recipe] = process.argv.slice(2);
if (!out || !photo !== !recipe) throw new Error('usage: gpu-diagnosis.ts out.html [photo recipe.json]');
const root = fileURLToPath(new URL('..', import.meta.url));

const allow = [resolve(root, '../..'), ...(photo ? [resolve(photo)] : [])];
const server = await createServer({ root, logLevel: 'warn', server: { port: 0, fs: { allow } } });
await server.listen();
const executablePath = process.env.CHROMIUM;
const launch = () =>
  chromium.launch({
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
let reference: string;
try {
  const own = photo && {
    rawUrl: `/@fs${resolve(photo)}`,
    params: JSON.parse(readFileSync(recipe!, 'utf8')) as EditParams,
  };
  const capture = async (at: number) => {
    const browser = await launch();
    try {
      const page = await browser.newPage();
      await page.goto(new URL('perf/gpu/diagnosis/capture.html', server.resolvedUrls!.local[0]).href);
      await page.waitForFunction(() => typeof window.capture === 'function');
      const text = await page.evaluate(([raw, own, part]) => window.capture(raw, own, part), [
        `/@fs${root}src/landing/samples/stockholm.dng`,
        own || null,
        { at, of: PAGES },
      ] as const);
      return await decode(text);
    } finally {
      await browser.close();
    }
  };
  const [first, ...others] = await Promise.all(Array.from({ length: PAGES }, (_, at) => capture(at)));
  for (const { chains } of others)
    chains.forEach((c, i) => c.probes.forEach((p, k) => (first!.chains[i]!.probes[k] ??= p)));
  reference = await encode(first!);
} finally {
  await server.close();
}

const built = await build({
  root,
  configFile: false,
  logLevel: 'warn',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false,
    lib: { entry: `${root}perf/gpu/diagnosis/page.ts`, formats: ['iife'], name: 'diagnosis' },
  },
});
const chunk = (Array.isArray(built) ? built[0]! : built) as { output: { code?: string }[] };
const script = chunk.output[0]!.code!.replaceAll('</script', '<\\/script');
writeFileSync(
  out,
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>RAWtisserie GPU diagnosis</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; color: #222; background: #eee; }
  pre { font-size: 12px; white-space: pre-wrap; background: #fff; padding: 1rem; }
  button { font: inherit; padding: 0.5rem 1rem; }
</style>
<h1>RAWtisserie GPU diagnosis</h1>
<p>This finds which part of RAWtisserie's rendering the graphics card gets wrong. It may take
several minutes, and the page may freeze for a few seconds at a time. Nothing is sent anywhere:
save the report at the end and send it.</p>
<p><strong id="status">Starting…</strong></p>
<button hidden>Save the report</button>
<pre></pre>
<script type="text/plain" id="reference">${reference}</script>
<script>${script}</script>
</html>
`,
);
console.log(`${out}: ${(readFileSync(out).length / 1e6).toFixed(1)} MB`);
