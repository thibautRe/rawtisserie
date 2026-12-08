import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { type Plugin, defineConfig } from 'vite';
import { SESSION_COOKIE } from '../server/src/auth/sessionCookie.ts';
import { isLandingVisit, landingHtml } from '../server/src/landingPage.ts';
import { appManifest } from './appManifest.ts';

/**
 * Cross-origin isolation, report-only, as the server sends it in production
 * (`apps/server/src/isolation.ts`, which logs the reports).
 */
const ISOLATION_REPORT_ONLY_HEADERS = {
  'Reporting-Endpoints': 'isolation="/api/reports"',
  'Cross-Origin-Opener-Policy-Report-Only': 'same-origin; report-to="isolation"',
  'Cross-Origin-Embedder-Policy-Report-Only': 'require-corp; report-to="isolation"',
};

const API = 'http://127.0.0.1:4000';

/**
 * The landing page's start as the server sends it (`landingPage.ts`): marked for a signed-out
 * visit to `/`, when the API server says the instance shows it.
 */
function landingStart(): Plugin {
  return {
    name: 'landing-start',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.originalUrl ?? req.url ?? '';
        const hasSession = new RegExp(`(^|;\\s*)${SESSION_COOKIE}=`).test(req.headers.cookie ?? '');
        if (req.method !== 'GET' || !isLandingVisit(url, hasSession, true)) return next();
        try {
          const config = (await (await fetch(`${API}/api/auth/config`)).json()) as { landingPage?: boolean };
          if (!config.landingPage) return next();
          const html = landingHtml(readFileSync(new URL('index.html', import.meta.url), 'utf8'));
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end(await server.transformIndexHtml(url, html));
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), appManifest(), landingStart()],
  server: {
    port: 5173,
    headers: ISOLATION_REPORT_ONLY_HEADERS,
    proxy: {
      '/api': { target: API, xfwd: true },
      // The MCP server (roadmap 8.17), so the setup Settings shows works in development too.
      '/mcp': { target: 'http://127.0.0.1:4000', xfwd: true },
      // Its sign-in (OAuth): discovery and the application's endpoints. `/oauth/authorize`
      // is the app's own page.
      '/.well-known': { target: 'http://127.0.0.1:4000', xfwd: true },
      '^/oauth/(token|register|revoke)': { target: 'http://127.0.0.1:4000', xfwd: true },
    },
  },
  preview: { headers: ISOLATION_REPORT_ONLY_HEADERS },
  worker: { format: 'es' },
  // The wasm-bindgen glue must not be pre-bundled or its `new URL(..., import.meta.url)` breaks.
  optimizeDeps: { exclude: ['@rawtisserie/pipeline'] },
});
