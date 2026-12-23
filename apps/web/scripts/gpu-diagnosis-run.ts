/**
 * Opens a GPU diagnosis page (`gpu-diagnosis.ts`) in a browser and prints its report.
 *
 *   node scripts/gpu-diagnosis-run.ts page.html [browser] [ANGLE backend]
 *
 * `browser`: `chromium` (the default), `chrome` or `msedge` (installed ones), or `firefox`.
 * `ANGLE backend`: Chromium's `--use-angle` (`d3d11`, `d3d11-warp`, `gl`, `swiftshader`…).
 * `OPTIONS`: the page's (`all`, `seconds=60`). Exits with 1 when a recipe is wrong there. `BREAK=1` breaks the shader first (a check of the
 * page itself): exponents off by one in `log2_fast`.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox } from 'playwright';

const [file, name = 'chromium', angle] = process.argv.slice(2);
if (!file) throw new Error('usage: gpu-diagnosis-run.ts page.html [browser] [ANGLE backend]');
const executablePath = process.env.CHROMIUM;
const browser =
  name === 'firefox'
    ? await firefox.launch({ firefoxUserPrefs: { 'webgl.force-enabled': true } })
    : await chromium.launch({
        ...(executablePath ? { executablePath } : { channel: name }),
        args: [...(angle ? [`--use-angle=${angle}`] : []), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
      });
try {
  const page = await browser.newPage();
  if (process.env.BREAK)
    await page.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the context below
      const { shaderSource } = proto;
      proto.shaderSource = function (shader, source) {
        shaderSource.call(this, shader, source.replace('& 0xffu) - 127);', '& 0xffu) - 126);'));
      };
    });
  await page.goto(pathToFileURL(resolve(file)).href + `#${process.env.OPTIONS ?? ''}`);
  await page.waitForFunction(() => window.diagnosis, undefined, { timeout: 900_000 });
  const { wrong, text } = (await page.evaluate(() => window.diagnosis))!;
  console.log(text);
  if (wrong) process.exitCode = 1;
} finally {
  await browser.close();
}
