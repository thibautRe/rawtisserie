/**
 * What the browser needs to estimate photo maps itself (roadmap 4.23's runner): the
 * models' files, public like raw denoise's (the public developer has no account), and
 * where a library version's map goes once estimated. The developer asks first
 * (`GET /api/versions/:id/<kind>?estimate=browser`, in `photos/views.ts`), which claims
 * the photo for it.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { MAP_KINDS, MAP_MODELS } from '@rawtisserie/pipeline';
import { currentUser, requireUser } from '../auth/routes.ts';
import { badRequest, notFound } from '../errors.ts';
import { notForAgents } from '../mcp/exposure.ts';
import { receiveMap } from '../photos/maps.ts';
import { Id, findVersion } from '../photos/routes.ts';
import { renderSource } from '../render/source.ts';
import { mapModelFile } from './model.ts';

/** The nets the browser runs, by id: their files, pinned by hash where they're fetched. */
const NET_FILES: Readonly<Record<string, () => string>> = Object.fromEntries(
  MAP_KINDS.map((kind) => [MAP_MODELS[kind], () => mapModelFile(kind)]),
);

/** A net's file, cached for good: an id never names another file. */
export async function netModelRoutes(app: FastifyInstance) {
  app.get(
    '/api/net-models/:id',
    { config: { mcp: notForAgents('model files for the browser’s neural nets') } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const file = Object.hasOwn(NET_FILES, id) ? NET_FILES[id]!() : null;
      const info = file ? await stat(file).catch(() => null) : null;
      if (!file || !info?.isFile()) return reply.code(404).send({ error: 'Model not found' });
      return reply
        .header('content-type', 'application/octet-stream')
        .header('content-length', info.size)
        .header('cache-control', 'public, max-age=31536000, immutable')
        .send(createReadStream(file));
    },
  );
}

/** A version's photo's maps, estimated by the browser (in the API's body limit). */
export async function mapUploadRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) =>
    done(null, body),
  );

  for (const kind of MAP_KINDS) {
    /**
     * Keep the map (`Developer.encodeMap`'s bytes) unless the photo has one: answers the
     * map the photo keeps, which the developer then uses, so it renders as previews do.
     */
    app.put(
      `/api/versions/:id/${kind}`,
      { config: { mcp: notForAgents(`${kind} maps the browser’s developer estimated`) } },
      async (request, reply) => {
        const { id } = Id.parse(request.params);
        await findVersion(currentUser(request).id, id, { inTrash: true });
        const source = await renderSource(id);
        if (!source) throw notFound('Photo not found');
        if (!Buffer.isBuffer(request.body)) throw badRequest('Send the map as application/octet-stream');
        const map = await receiveMap(kind, source, request.body);
        if (!map) throw badRequest(`Not a ${kind} map`);
        return reply
          .header('content-type', 'application/octet-stream')
          .header('content-length', map.length)
          .header('cache-control', 'no-store')
          .send(Buffer.from(map));
      },
    );
  }
}
