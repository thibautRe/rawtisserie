/**
 * The logo's mark as files, from `src/components/Logo.tsx`: `src/assets/favicon.svg` (its
 * 16 px drawing) and `src/assets/logo.svg` (its large one, which `app-icons.mjs` draws the
 * home-screen icons from). Run again when the mark changes, then `app-icons.mjs`:
 *
 *   node apps/web/scripts/logo-svgs.ts && node apps/web/scripts/app-icons.mjs
 *
 * Logo.tsx is TSX, which Node can't run: Vite loads it, as the app's server would.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type * as Logo from '../src/components/Logo.tsx';

type LogoModule = typeof Logo;

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
try {
  const { MarkContent } = (await server.ssrLoadModule('/src/components/Logo.tsx')) as LogoModule;
  // Inside its <svg>, or React takes clipPath and linearGradient for HTML and warns.
  const svg = (size: number) =>
    renderToStaticMarkup(
      createElement(
        'svg',
        { xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 64 64' },
        createElement(MarkContent, { size, id: 'logo' }),
      ),
    ) + '\n';
  const note = (what: string) =>
    `<!-- The logo's mark (${what}), made from components/Logo.tsx by scripts/logo-svgs.ts. -->\n`;
  writeFileSync(`${root}src/assets/favicon.svg`, note('its 16 px drawing') + svg(16));
  writeFileSync(`${root}src/assets/logo.svg`, note('its large drawing') + svg(64));
} finally {
  await server.close();
}
