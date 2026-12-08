import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HtmlTagDescriptor, Plugin } from 'vite';

/**
 * The app installed on a phone's home screen (roadmap 10.3): a web app manifest that opens
 * it on its own, without the browser's bars (`display: standalone`), and its icons
 * (`src/assets/app-icons/`, made by `scripts/app-icons.mjs`).
 *
 * They go under `/assets/` with their content's hash in their names, as Vite's own files:
 * the server serves only that folder as files (anything else is the app's page), and
 * keeps the files of earlier builds there. The page (`index.html`) gets the tags.
 */
const ICONS = fileURLToPath(new URL('./src/assets/app-icons/', import.meta.url));
/** The app's background and its panels' (`bg`, `bg.panel` in theme.ts, dark). */
const BACKGROUND = '#1b1a19';
const THEME = '#232120';

interface File {
  fileName: string;
  source: Buffer | string;
}

function hashed(name: string, ext: string, source: Buffer | string): File {
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 8);
  return { fileName: `assets/${name}-${hash}.${ext}`, source };
}

function files() {
  const icon = (name: string) => hashed(name, 'png', readFileSync(`${ICONS}${name}.png`));
  const icons = {
    192: icon('icon-192'),
    512: icon('icon-512'),
    maskable: icon('icon-maskable-512'),
    apple: icon('apple-touch-icon'),
  };
  const manifest = hashed(
    'manifest',
    'webmanifest',
    JSON.stringify({
      id: '/',
      name: 'RAWtisserie',
      short_name: 'RAWtisserie',
      description: 'Photo library and RAW developer.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: BACKGROUND,
      theme_color: THEME,
      icons: [
        { src: `/${icons[192].fileName}`, sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: `/${icons[512].fileName}`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: `/${icons.maskable.fileName}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    }),
  );
  const tags: HtmlTagDescriptor[] = [
    { tag: 'link', attrs: { rel: 'manifest', href: `/${manifest.fileName}` }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${icons.apple.fileName}` }, injectTo: 'head' },
    { tag: 'meta', attrs: { name: 'theme-color', content: THEME }, injectTo: 'head' },
    // iOS before it read the manifest's `display`, and its name under the icon.
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-capable', content: 'yes' }, injectTo: 'head' },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: 'RAWtisserie' }, injectTo: 'head' },
    // Its status bar dark, as the app (the default is white), the page below it.
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-status-bar-style', content: 'black' }, injectTo: 'head' },
  ];
  return { all: [...Object.values(icons), manifest], tags };
}

export function appManifest(): Plugin {
  let made: ReturnType<typeof files>;
  return {
    name: 'rawtisserie:app-manifest',
    buildStart() {
      made = files();
      if (this.meta.watchMode) return;
      for (const f of made.all) this.emitFile({ type: 'asset', fileName: f.fileName, source: f.source });
    },
    transformIndexHtml: () => (made ?? files()).tags,
    // In development, the same files at the same addresses.
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = (made ?? files()).all.find((f) => `/${f.fileName}` === req.url);
        if (!file) return next();
        res.setHeader('content-type', file.fileName.endsWith('.png') ? 'image/png' : 'application/manifest+json');
        res.end(file.source);
      });
    },
  };
}
