// Spike (roadmap 2.8): runs spike.js in a browser on data from
// `cargo run --release --example gpu_spike -- photo out-dir 1344x896 …`.
//   node spikes/gpu/run.mjs <out-dir> [browser: chromium|firefox|webkit] [--headed]
// Prints one JSON result per size found in <out-dir>.
// WASM_DIR: the wasm build (`npm run build:wasm`), packages/pipeline/wasm by default;
// ANGLE: Chromium's GL backend (metal by default; swiftshader for the CPU fallback).
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import playwright from 'playwright';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, '../..');
const [dataDir, browserName = 'chromium', ...flags] = process.argv.slice(2);
const headed = flags.includes('--headed');
const types = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.html': 'text/html',
};
const mounts = {
  '/spike/': here,
  '/data/': resolve(dataDir),
  '/wasm/': process.env.WASM_DIR ?? join(root, 'packages/pipeline/wasm'),
};

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const mount = Object.keys(mounts).find((m) => path.startsWith(m));
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>GPU spike</title>');
    return;
  }
  try {
    const body = await readFile(join(mounts[mount], path.slice(mount.length)));
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await playwright[browserName].launch({
  headless: !headed,
  ...(browserName === 'chromium' && {
    channel: 'chromium', // the full browser in its new headless mode, with the GPU
    args: [
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      `--use-angle=${process.env.ANGLE ?? 'metal'}`,
      '--enable-unsafe-swiftshader',
    ],
  }),
});
const page = await browser.newPage();
page.on('console', (m) => console.error(`[page] ${m.text()}`));
await page.goto(origin);
const sizes = (await readdir(resolve(dataDir))).filter((d) => /^\d+x\d+$/.test(d));
sizes.sort((a, b) => parseInt(a) - parseInt(b));
for (const size of sizes) {
  const big = parseInt(size) > 3000;
  const result = await page.evaluate(
    async ([dir, wasm, opts]) => (await import('/spike/spike.js')).run(dir, wasm, opts),
    [`/data/${size}`, '/wasm/pipeline.js', { frames: 30, wasmFrames: big ? 1 : 3 }],
  );
  console.log(JSON.stringify({ browser: browserName, ...result }));
}
await browser.close();
server.close();
