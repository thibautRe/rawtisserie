/**
 * Zoomed-in views of a version, and what agents see and measure of it
 * (registered by `photoRoutes`, in `routes.ts`, behind its `requireUser`).
 */
import {
  type InspectViewRequest,
  type MaskMeasureRequest,
  type MaskMeasures,
  type VersionFrame,
  type VersionSharpness,
  type OutputMeasures,
  type ZoomInfo,
  type VersionFocus,
} from '@rawtisserie/api';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  MAP_KINDS,
  type MapKind,
  focusCells,
  focusView,
  type EditParams,
  normalizeEditParams,
  originalRecipe,
} from '@rawtisserie/pipeline';
import { currentUser } from '../auth/routes.ts';
import { db, historyEntries, photos } from '../db.ts';
import { badRequest, notFound } from '../errors.ts';
import { renderSource } from '../render/source.ts';
import type { ZoomRenderer } from '../render/zoom.ts';
import { ZOOM_TILE } from '../render/zoomTypes.ts';
import sharp from 'sharp';
import { gridSvg } from './grid.ts';
import { paintFocus, sharpnessOf } from './sharpness.ts';
import { outputMeasures } from '../render/measure.ts';
import { clientGone, zoomFailed } from './library.ts';

import { claimMap, releaseMap, sendMap, sendMapBytes, storedMap, withMaps } from './maps.ts';
import { mapAvailable } from '../maps/model.ts';
import { photoFocus, storeFocus } from './focus.ts';
import { RATE_LIMITS } from '../limits.ts';
import { type McpExposure, agents, notForAgents } from '../mcp/exposure.ts';
import { Id, findVersion } from './routes.ts';

/** `estimate=browser`: the developer estimates the map itself if there's none; `server`: it couldn't. */
const MapQuery = z.object({ model: z.string().optional(), estimate: z.enum(['browser', 'server']).optional() });

export function viewRoutes(app: FastifyInstance, { zoom }: { zoom: ZoomRenderer }) {
  // ── Zoomed-in views (culling loupe) ──────────────────────────────────────

  // The trash's loupe zooms too (and shows focus).
  const zoomSource = async (ownerId: string, id: string, released?: MapKind) => {
    await findVersion(ownerId, id, { inTrash: true });
    const source = await renderSource(id);
    if (!source) throw notFound('Photo not found');
    if (released) releaseMap(released, source.photoId);
    // A recipe with depth or sky parts reads the photo's maps (estimated first if need be).
    return withMaps(zoom, source).catch(() => source);
  };
  /**
   * The zoom levels of a version's current recipe (level 0 is 100 %, each next one half
   * of it), and the key its tiles are cached under (the history revision).
   */
  app.get(
    '/api/versions/:id/zoom',
    { config: { mcp: notForAgents('the loupe’s tiles: agents zoom with view_photo’s region') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const { levels, focus, measured } = await zoom.levels(source, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      if (measured) await storeFocus(source.photoId, source.storageKey, measured);
      return { key: String(source.revision), tileSize: ZOOM_TILE, levels, focus } satisfies ZoomInfo;
    },
  );

  /**
   * Where the photo is in focus (roadmap 8.9): its stored map, measured once from the
   * original, whatever file the developer has open (a fast copy can't tell).
   */
  app.get(
    '/api/versions/:id/focus',
    { config: { mcp: notForAgents('the developer’s focus overlay: agents use sharpness and view_photo’s focus') } },
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const map = await photoFocus(zoom, source, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      return { map } satisfies VersionFocus;
    },
  );

  for (const kind of MAP_KINDS) {
    /**
     * The photo's map of `kind` (roadmap 4.23: depth, sky), which masks' parts of that
     * kind read: estimated the first time it's asked for, then stored (`photos/maps.ts`).
     * With `estimate=browser` (a developer that can run the net), the stored map or else
     * 404, and the photo is claimed for the browser, which sends its map (`PUT`,
     * `maps/routes.ts`); 204 when this server has no model to give it. `estimate=server`:
     * the browser couldn't, so its claim ends and the server estimates it now.
     */
    app.get(
      `/api/versions/:id/${kind}`,
      { config: { mcp: notForAgents(`the developer’s ${kind} map: agents set ${kind} parts with set_mask`) } },
      async (request, reply) => {
        const { id } = Id.parse(request.params);
        const { estimate } = MapQuery.parse(request.query);
        if (estimate !== 'browser') {
          const source = await zoomSource(currentUser(request).id, id, estimate === 'server' ? kind : undefined);
          return sendMap(reply, zoom, kind, source);
        }
        await findVersion(currentUser(request).id, id, { inTrash: true });
        const source = await renderSource(id);
        if (!source) throw notFound('Photo not found');
        const stored = await storedMap(kind, source);
        if (stored) return sendMapBytes(reply, stored);
        if (!mapAvailable(kind)) return reply.code(204).header('cache-control', 'no-store').send();
        claimMap(kind, source.photoId);
        return reply
          .code(404)
          .header('cache-control', 'no-store')
          .send({ error: `No ${kind} map yet` });
      },
    );
  }

  /** One tile of a zoom level (`ZOOM_TILE` square, smaller at the right and bottom edges). */
  app.get(
    '/api/versions/:id/zoom/:level/:col/:row',
    {
      config: {
        mcp: notForAgents('the loupe’s tiles: agents zoom with view_photo’s region'),
        rateLimit: RATE_LIMITS.zoomTiles,
      },
    },
    async (request, reply) => {
      const { id, level, col, row } = Id.extend({
        level: z.coerce.number().int().min(0).max(8),
        col: z.coerce.number().int().min(0).max(1000),
        row: z.coerce.number().int().min(0).max(1000),
      }).parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const jpeg = await zoom.tile(source, level, col, row, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      const versioned = (request.query as Record<string, string>).k === String(source.revision);
      return reply
        .header('content-type', 'image/jpeg')
        .header('cache-control', versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache')
        .send(Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength));
    },
  );

  // ── Inspecting a version (roadmap 8.17: what agents see to mask it) ──────
  // Renders of the current recipe by the zoom worker (which keeps the photo decoded),
  // in its frame: what the MCP server's mask tools read and draw in.

  const Fraction = z.number().min(0).max(1);
  const Point = z.tuple([Fraction, Fraction]);
  const Rect = z.tuple([Fraction, Fraction, Fraction, Fraction]);
  /** The inspecting routes' options: their rate limit, and the tools that use them. */
  const inspectConfig = (mcp: McpExposure) => ({ config: { rateLimit: RATE_LIMITS.inspect, mcp } });

  /** The current recipe's frame at full size, and how it maps onto the sensor (where shapes live). */
  app.get(
    '/api/versions/:id/frame',
    inspectConfig(agents('set_mask', 'get_mask', 'set_crop')),
    async (request, reply) => {
      const { id } = Id.parse(request.params);
      const source = await zoomSource(currentUser(request).id, id);
      const frame = await zoom.frame(source, clientGone(reply)).catch((err) => {
        throw zoomFailed(err);
      });
      return { revision: source.revision, ...frame } satisfies VersionFrame;
    },
  );

  const InspectOverlay = z.object({
    instance: z.string().max(100),
    part: z.enum(['mask', 'luminance', 'saturation', 'hue', 'red', 'green', 'blue', 'depth', 'sky']),
    values: z.boolean(),
  });
  /**
   * A version's focus map on its frame (roadmap 8.9), measured now if it never was (then
   * stored, as the loupe's levels do); null if the photo has none.
   */
  const focusOnFrame = async (source: Awaited<ReturnType<typeof zoomSource>>, reply: FastifyReply) => {
    const { levels, focus, measured } = await zoom.levels(source, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    if (measured) await storeFocus(source.photoId, source.storageKey, measured);
    if (!focus) return null;
    const { width, height } = levels[0]!;
    return { view: focusView(focus.map, await focusCells(focus.map), focus.mapping, width, height), width, height };
  };

  /**
   * `source` rendering history step `step` of the version rather than its current one
   * (0: the original, as the developer's step 0 shows it).
   */
  const atStep = async (source: Awaited<ReturnType<typeof zoomSource>>, id: string, step: number) => {
    let params: EditParams;
    if (step === 0) {
      const photo = await photos(db).findOne({ id: source.photoId });
      if (!photo?.exif) throw badRequest('The original isn’t known yet: try again once the photo is rendered');
      params = originalRecipe(photo.exif as never);
    } else {
      const entry = await historyEntries(db).findOne({ version_id: id, seq: step });
      if (!entry) throw notFound(`No step ${step} in this photo’s history`);
      params = normalizeEditParams(entry.recipe);
    }
    return { ...source, params, autoDefaults: false, importedEdits: null };
  };

  const InspectView = z.object({
    size: z.number().int().min(64).max(2048),
    region: Rect.refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, 'An empty region').optional(),
    overlay: InspectOverlay.optional(),
    grid: z.boolean().optional(),
    focus: z.boolean().optional(),
    step: z.number().int().min(0).optional(),
  }) satisfies z.ZodType<InspectViewRequest & { grid?: boolean }>;

  /**
   * A render of the current recipe as JPEG (interactive quality, as the developer shows
   * it), of a region if asked (up to 100 %), with the mask overlay and a grid of the
   * frame's fractions if asked.
   */
  app.post('/api/versions/:id/view', inspectConfig(agents('view_photo')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const body = InspectView.parse(request.body);
    const current = await zoomSource(currentUser(request).id, id);
    const at = body.step === undefined ? current : await atStep(current, id, body.step);
    // Another step's recipe may read the photo's maps, and a view of one always does.
    const part = body.overlay?.part;
    const viewed = part === 'depth' || part === 'sky' ? part : undefined;
    const source = await withMaps(zoom, at, viewed).catch(() => at);
    const region = body.region ?? null;
    const { rgba, width, height } = await zoom
      .view(source, body.size, region, body.overlay ?? null, clientGone(reply))
      .catch((err) => {
        throw zoomFailed(err);
      });
    if (body.focus) {
      const focus = await focusOnFrame(source, reply);
      if (focus) paintFocus(rgba, width, height, focus.view, region ?? [0, 0, 1, 1]);
    }
    let image = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
      raw: { width, height, channels: 4 },
    });
    if (body.grid) image = image.composite([{ input: Buffer.from(gridSvg(width, height, region ?? [0, 0, 1, 1])) }]);
    const jpeg = await image.removeAlpha().jpeg({ quality: 85 }).toBuffer();
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, no-cache').send(jpeg);
  });

  const Area = z.union([
    z.object({ name: z.string().max(100).optional(), rect: Rect }),
    z.object({
      name: z.string().max(100).optional(),
      ellipse: z.object({ center: Point, size: z.tuple([Fraction, Fraction]), rotation: z.number().optional() }),
    }),
    z.object({ name: z.string().max(100).optional(), polygon: z.array(Point).min(3).max(200) }),
  ]);
  const MeasureRequest = z.object({
    instance: z.string().max(100),
    areas: z.array(Area).max(10),
  }) satisfies z.ZodType<MaskMeasureRequest>;

  const OutputRequest = z.object({ areas: z.array(Area).max(10).default([]) });

  /** The final image's tones and clipping (its render, as displayed), in areas of the frame. */
  app.post('/api/versions/:id/output', inspectConfig(agents('measure_photo')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { areas } = OutputRequest.parse(request.body ?? {});
    const source = await zoomSource(currentUser(request).id, id);
    const { rgba, width, height } = await zoom.view(source, 1024, null, null, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    return { revision: source.revision, areas: outputMeasures(rgba, width, height, areas) } satisfies OutputMeasures;
  });

  const SharpnessRequest = z.object({ areas: z.array(Area).max(10).default([]) });

  /** How sharp areas of a version's frame are (its focus map): the whole frame if none. */
  app.post('/api/versions/:id/sharpness', inspectConfig(agents('sharpness')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { areas } = SharpnessRequest.parse(request.body ?? {});
    const source = await zoomSource(currentUser(request).id, id);
    const focus = await focusOnFrame(source, reply);
    if (!focus) throw notFound('No focus map for this photo');
    return {
      revision: source.revision,
      areas: sharpnessOf(focus.view, areas, focus.width / focus.height),
    } satisfies VersionSharpness;
  });

  /** What a maskable instance's mask ranges measure on its input, in areas of the frame. */
  app.post('/api/versions/:id/measure', inspectConfig(agents('measure_photo')), async (request, reply) => {
    const { id } = Id.parse(request.params);
    const { instance, areas } = MeasureRequest.parse(request.body);
    const source = await zoomSource(currentUser(request).id, id);
    const measured = await zoom.measure(source, 1024, instance, areas, clientGone(reply)).catch((err) => {
      throw zoomFailed(err);
    });
    return { revision: source.revision, areas: measured } satisfies MaskMeasures;
  });
}
