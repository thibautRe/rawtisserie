import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError } from 'fastify';
import { ZodError } from 'zod';
import { accountRoutes } from './accounts/routes.ts';
import { authPlugin, authRoutes } from './auth/routes.ts';
import { config } from './config.ts';
import { isLandingVisit, isPageRequest, landingHtml } from './landingPage.ts';
import { SESSION_COOKIE } from './auth/sessions.ts';
import { exportRoutes } from './exports/routes.ts';
import { ExportRunner, exportLinkRoutes, serverExportRoutes } from './exports/server.ts';
import { isolationReports } from './isolation.ts';
import { rateLimits } from './limits.ts';
import { denoiseRoutes } from './denoise/routes.ts';
import { depthUploadRoutes, netModelRoutes } from './depth/routes.ts';
import { lutRoutes } from './luts/routes.ts';
import { mcpRoutes } from './mcp/routes.ts';
import { photoRoutes } from './photos/routes.ts';
import { collectionRoutes } from './photos/collections.ts';
import { filterPresetRoutes } from './photos/filterPresets.ts';
import { trashRoutes } from './photos/trash.ts';
import { curateRoutes } from './photos/curate.ts';
import { mergeRoutes } from './photos/merge.ts';
import { uploadLinkRoutes, uploadRoutes } from './photos/uploads.ts';
import { keptDenoiseRoutes } from './photos/keptDenoise.ts';
import { tagRoutes } from './photos/tags.ts';
import { receiveRoutes } from './transfer/receive.ts';
import { TransferRunner, sendRoutes } from './transfer/send.ts';
import { tokenRoutes } from './transfer/tokens.ts';
import { presetRoutes } from './presets/routes.ts';
import { shareRoutes } from './shares/routes.ts';
import { RenderQueue } from './render/queue.ts';
import { EmbeddingQueue } from './embeddings/queue.ts';
import { ZoomRenderer } from './render/zoom.ts';
import { keepAssets } from './webAssets.ts';
import { oauthRoutes } from './oauth/routes.ts';
import { notForAgents, requireMcpExposure } from './mcp/exposure.ts';

export async function buildApp() {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    bodyLimit: 2 * 1024 * 1024,
    // Behind a proxy (Caddy in `deploy/`): the client's address from X-Forwarded-For.
    trustProxy: config.trustProxy,
  });
  // Every /api/ route says whether agents can do what it does (roadmap 8.17): before any.
  requireMcpExposure(app);
  // Each render stored is embedded again (search by description, roadmap 8.16).
  const embeddings = new EmbeddingQueue(app.log);
  const zoom = new ZoomRenderer(app.log);
  const renderQueue = new RenderQueue(app.log, { afterRender: (id) => embeddings.rendered(id), zoom });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: 'Invalid request', issues: error.issues });
    }
    const status = error.statusCode ?? 500;
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    return reply.code(status).send({ error: status >= 500 ? 'Internal server error' : error.message });
  });

  // Cookies are SameSite=Lax; additionally refuse cross-origin state-changing requests.
  // (X-Forwarded-Host is set by the dev proxy; a cross-site page cannot set it without
  // a CORS preflight, which this server never grants.)
  app.addHook('onRequest', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    // OAuth's endpoints for applications use no cookie: nothing for another site to ride on.
    if (/^\/oauth\/(token|register|revoke)(\?|$)/.test(request.url)) return;
    const origin = request.headers.origin;
    const hosts = [request.headers.host, request.headers['x-forwarded-host']].flat();
    if (origin && !hosts.includes(new URL(origin).host)) {
      return reply.code(403).send({ error: 'Cross-origin request refused' });
    }
  });

  // Before any route: it's applied to routes as they're added.
  await rateLimits(app);
  // Not encapsulated: its headers must go on every response, static files included.
  await isolationReports(app);
  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, { limits: { fileSize: config.maxUploadBytes, files: 500 } });
  await app.register(authPlugin);
  await app.register(authRoutes);
  await app.register(photoRoutes, { renderQueue, zoom });
  await app.register(trashRoutes);
  await app.register(mergeRoutes);
  await app.register(curateRoutes);
  await app.register(uploadRoutes, { renderQueue });
  await app.register(keptDenoiseRoutes, { renderQueue });
  await app.register(depthUploadRoutes);
  // Upload addresses (an agent's imports): signed out, the address authorises.
  await app.register(uploadLinkRoutes);
  await app.register(tagRoutes);
  await app.register(collectionRoutes);
  await app.register(shareRoutes, { zoom });
  const transfers = new TransferRunner(app.log);
  // A pull takes what it brings through the app's own routes.
  transfers.app = app;
  await app.register(tokenRoutes);
  await app.register(receiveRoutes, { renderQueue });
  await app.register(sendRoutes, { runner: transfers });
  await app.register(presetRoutes);
  await app.register(filterPresetRoutes);
  await app.register(exportRoutes);
  // Exports rendered on the server (admins), and their files' addresses (signed out).
  const exports = new ExportRunner(app.log, (versions) => versions.forEach((id) => renderQueue.enqueue(id)), zoom);
  await app.register(serverExportRoutes, { runner: exports });
  await app.register(exportLinkRoutes);
  await app.register(lutRoutes, { renderQueue });
  await app.register(denoiseRoutes);
  await app.register(netModelRoutes);
  await app.register(accountRoutes, { renderQueue });
  await app.register(mcpRoutes);
  await app.register(oauthRoutes);

  app.get('/api/health', { config: { mcp: notForAgents('the server’s health check') } }, async () => ({ ok: true }));

  // In production, serve the built web app (with client-side routing fallback).
  if (existsSync(config.webDistDir)) {
    // Its files, from this build and the ones before (see `webAssets.ts`).
    const assetsDir = path.join(config.storageDir, 'web-assets');
    const kept = await keepAssets(path.join(config.webDistDir, 'assets'), assetsDir);
    app.log.info(kept, 'web assets');
    await app.register(fastifyStatic, {
      root: assetsDir,
      prefix: '/assets/',
      // Named by a hash of their content: kept without asking again. index.html (sent
      // from the build, below) is checked every time, so a deploy shows on the next load.
      cacheControl: false,
      setHeaders: (reply, file) =>
        reply.header(
          'cache-control',
          path.dirname(file) === assetsDir ? 'public, max-age=31536000, immutable' : 'no-cache',
        ),
    });
    // The landing page's start (`landingPage.ts`): the build's page doesn't change while running.
    const landing = config.landingPage
      ? landingHtml(readFileSync(path.join(config.webDistDir, 'index.html'), 'utf8'))
      : null;
    app.setNotFoundHandler((request, reply) => {
      // Not index.html for a file that isn't there (asked for by a page from a build gone
      // for KEEP_DAYS): a 404 fails clearly.
      if (isPageRequest(request.method, request.url)) {
        // Never in a frame: a page could hide its buttons under its own (the OAuth consent page's).
        reply.header('x-frame-options', 'DENY').header('content-security-policy', "frame-ancestors 'none'");
        // `/` is the landing page or the app's page by the session cookie.
        if (landing && request.url === '/') reply.header('vary', 'cookie');
        if (landing && isLandingVisit(request.url, !!request.cookies[SESSION_COOKIE], config.landingPage))
          return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(landing);
        return reply.sendFile('index.html', config.webDistDir);
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  app.addHook('onClose', async () => {
    transfers.stop();
    await Promise.all([renderQueue.stop(), zoom.stop(), exports.stop(), embeddings.stop()]);
  });

  return { app, renderQueue, embeddings, transfers, exports };
}
