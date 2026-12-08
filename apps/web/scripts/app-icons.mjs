/**
 * The app's home-screen icons (`src/assets/app-icons/`), from the logo's small mark
 * (`src/assets/favicon.svg`) on the app's background. Run again if the mark changes:
 *
 *   node apps/web/scripts/app-icons.mjs
 *
 * `any`: the mark on a rounded square, as launchers show it; `maskable`: the background
 * to the edges, the mark inside the safe circle (80 %), for launchers that cut their own
 * shape; `apple-touch`: the same for iOS, which rounds the corners itself.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// sharp is the server's (hoisted to the root's node_modules).
const sharp = createRequire(import.meta.url)('sharp');
const assets = fileURLToPath(new URL('../src/assets/', import.meta.url));
const mark = readFileSync(`${assets}favicon.svg`, 'utf8').replace(/^<!--.*?-->\s*/s, '');
/** The app's background (`bg` in theme.ts, dark). */
const BG = '#1b1a19';

/** `size` px square, the mark `scale` of it, on a square rounded by `radius` (of the size). */
async function icon(file, size, scale, radius) {
  const inner = Math.round(size * scale);
  const offset = Math.round((size - inner) / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <rect width="${size}" height="${size}" rx="${size * radius}" fill="${BG}"/>
    <svg x="${offset}" y="${offset}" width="${inner}" height="${inner}" viewBox="0 0 64 64">${mark}</svg>
  </svg>`;
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(`${assets}app-icons/${file}`);
}

await icon('icon-192.png', 192, 0.8, 0.22);
await icon('icon-512.png', 512, 0.8, 0.22);
await icon('icon-maskable-512.png', 512, 0.62, 0);
await icon('apple-touch-icon.png', 180, 0.72, 0);
