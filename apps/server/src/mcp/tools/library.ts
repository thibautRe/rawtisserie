/** Searching, viewing and measuring photos: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import {
  LIBRARY_SORTS,
  type Facets,
  type MaskMeasures,
  type OutputMeasures,
  type Photo,
  type PhotoDetail,
  type VersionSharpness,
} from '@rawtisserie/api';
import { MASKABLE_KINDS, MODULE_KINDS, MODULE_TITLES, type ModuleKind } from '@rawtisserie/pipeline';
import { z } from 'zod';
import { ApiError, queryString } from '../api.ts';
import { SortSeed } from '../../photos/query.ts';
import {
  Uuid,
  Filters,
  SORTS,
  Region,
  Show,
  MeasureArea,
  json,
  refused,
  handle,
  collectionPaths,
  filterQuery,
  compactBrief,
  brief,
  entry,
  image,
  inspectView,
  maskable,
  currentRecipe,
  processingOrder,
  inputOf,
  instanceBrief,
} from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerLibrary({ server, api, has, links, read }: ToolContext) {
  if (has('read')) {
    server.registerTool(
      'search_photos',
      {
        title: 'Search photos',
        description:
          'Photos (versions) of the library matching the filters, with their metadata and curation. ' +
          'Answers the total, a page of them, and a link to the library showing them. Versions of a photo with ' +
          'several share its photoId. With compact, only ids, file names, capture times, curation and tags, up to ' +
          '500 a page.',
        inputSchema: z.object({
          filters: Filters.optional(),
          sort: z
            .enum(SORTS)
            .optional()
            .describe(LIBRARY_SORTS.map((s) => `${s.value}: ${s.description}`).join('; ')),
          seed: SortSeed,
          limit: z.number().int().min(1).max(500).optional().describe('At most 100 unless compact (default 50)'),
          offset: z.number().int().min(0).optional(),
          compact: z
            .boolean()
            .optional()
            .describe('Only ids, file names, capture times, rating, flag, colour label and tags'),
        }),
        annotations: read,
      },
      handle(async ({ filters, sort, seed, limit, offset, compact }) => {
        if (!compact && limit && limit > 100) return refused('At most 100 a page, or 500 with compact');
        const filtered = `${await filterQuery(api, filters ?? {})}&${queryString({ sort, seed })}`;
        const query = `${filtered}&${queryString({ limit: limit ?? 50, offset })}`;
        const [page, paths] = await Promise.all([
          api.get<{ versions: Photo[]; total: number }>(`/api/versions?${query}`),
          compact ? undefined : collectionPaths(api),
        ]);
        return json({
          total: page.total,
          offset: offset ?? 0,
          link: links.library(filtered),
          photos: page.versions.map((p) => (compact ? compactBrief(p) : brief(p, paths))),
        });
      }),
    );

    server.registerTool(
      'library_overview',
      {
        title: 'Library overview',
        description:
          'Counts under the filters (or of the whole library): per tag, camera, lens, file format, rating and ' +
          'collection, the capture dates and settings they span, and how many have no tag; and a link to the library ' +
          'showing them.',
        inputSchema: z.object({ filters: Filters.optional() }),
        annotations: read,
      },
      handle(async ({ filters }) => {
        const query = await filterQuery(api, filters ?? {});
        const [facets, pathOf] = await Promise.all([
          api.get<Facets>(`/api/versions/facets?${query}`),
          collectionPaths(api),
        ]);
        return json({
          link: links.library(query),
          ...facets.ranges,
          tags: facets.tags,
          cameras: facets.cameras,
          lenses: facets.lenses,
          formats: facets.formats,
          ratings: facets.ratings,
          collections: facets.collections.map((c) => ({
            collection: c.value ? (pathOf.get(c.value) ?? c.value) : 'none',
            count: c.count,
          })),
        });
      }),
    );

    server.registerTool(
      'get_photo',
      {
        title: 'Photo details',
        description:
          'A version: its metadata, curation, other versions of the photo, its edit history (labels), and its current ' +
          'recipe (each module instance with its parameters); links to it in the library and in the developer.',
        inputSchema: z.object({ id: Uuid }),
        annotations: read,
      },
      handle(async ({ id }) => {
        const [d, paths] = await Promise.all([api.get<PhotoDetail>(`/api/versions/${id}`), collectionPaths(api)]);
        const recipe = d.editParams;
        return json({
          ...brief(d, paths),
          link: links.library('', id),
          developLink: links.develop(id),
          metadata: d.exif,
          versions: d.versions.map((v) => ({ id: v.id, name: v.name, index: v.index, edited: v.edited })),
          history: d.history.map((h) => ({ step: h.seq, label: h.label, at: h.createdAt })),
          historyAt: d.historyEnd,
          historyNote:
            d.historyEnd < d.history.length ? 'Steps after historyAt are undone (redo brings them back).' : undefined,
          recipeOrder:
            'Modules in the order they run (fixed by kind): each works on the output of those before it, and its ' +
            'mask and measures read that.',
          recipe: recipe
            ? processingOrder(recipe).map((m, i) => ({ runs: i + 1, ...instanceBrief(m, recipe) }))
            : 'The original (no edits yet): get it with view_photo, edits start from the default recipe.',
        });
      }),
    );

    server.registerTool(
      'view_photo',
      {
        title: 'View a photo',
        description:
          'A version as it looks with its edits, as a JPEG image. Plain, its library preview. With region, grid or ' +
          'show, rendered for the purpose (slower the first time for a photo, which is decoded): region zooms into ' +
          'part of the frame (up to 100 %), grid draws lines labelled in fractions of the whole frame (the positions ' +
          'set_mask and measure_photo take), show paints a mask or what its ranges measure, focus tints sharp edges.',
        inputSchema: z.object({
          id: Uuid,
          size: z.number().int().min(256).max(2048).optional().describe('Long side in pixels, 1024 by default'),
          region: Region.optional(),
          grid: z.boolean().optional(),
          show: Show.optional(),
          focus: z
            .boolean()
            .optional()
            .describe("Tint the sharp edges green, as the loupe's focus overlay does: where the photo is in focus"),
          step: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe('Show this step of its history (get_photo lists them; 0: the original) rather than now'),
          compare: z
            .union([z.literal('previous'), z.number().int().min(0)])
            .optional()
            .describe('Also show this step (or the one before the current) next to it: before and after'),
        }),
        annotations: read,
      },
      handle(async ({ id, size, region, grid, show, focus, step, compare }) => {
        if (compare !== undefined) {
          const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
          const after = step ?? d.historyEnd;
          const before = compare === 'previous' ? after - 1 : compare;
          if (before < 0) throw new ApiError(400, 'Nothing before the original');
          const labelOf = (n: number) =>
            n === 0 ? 'the original' : (d.history.find((h) => h.seq === n)?.label ?? '?');
          const view = { size: size ?? 1024, region, grid, focus };
          const [a, b] = await Promise.all([
            inspectView(api, id, { ...view, step: before }),
            inspectView(api, id, { ...view, step: after }),
          ]);
          return {
            content: [
              { type: 'text', text: `Before: step ${before}, ${labelOf(before)}` },
              a,
              { type: 'text', text: `After: step ${after}, ${labelOf(after)}` },
              b,
            ],
          };
        }
        if (region || grid || show || focus || step !== undefined) {
          const overlay = show && {
            instance: maskable(await currentRecipe(api, id), show.module).id,
            part: show.part ?? 'mask',
            values: !!show.values,
          };
          return {
            content: [await inspectView(api, id, { size: size ?? 1024, region, grid, overlay, focus, step })],
          };
        }
        const p = await entry(api, id);
        const shown = await image(api, id, size ?? 1024);
        if (!shown)
          return refused(
            p.renderStatus === 'failed'
              ? `It couldn't be rendered: ${p.renderError}`
              : 'Not rendered yet: try again soon',
          );
        return { content: [shown] };
      }),
    );

    server.registerTool(
      'measure_photo',
      {
        title: 'Measure a photo',
        description:
          'Without module: the final image, as displayed, in areas of the frame (the whole frame if none): its ' +
          'lightness (luma 0…100, percentiles and a histogram in tenths) and the share of clipped highlights and ' +
          "crushed shadows; the quick check before and after an edit. With module: what that module's input " +
          'measures there, in the units its mask ranges (set_mask) and graphs take: percentiles (p5…p95) of ' +
          "luminance (EV from middle grey: where a tone curve's nodes fall), saturation, hue and each channel, and " +
          'how much its mask covers. A kind the photo has no instance of is measured where a new one would go.',
        inputSchema: z.object({
          id: Uuid,
          module: z
            .string()
            .optional()
            .describe('A module instance id (get_photo), or a maskable kind (its first instance, or a new one)'),
          areas: z
            .array(MeasureArea)
            .max(10)
            .optional()
            .describe('Rectangles, ellipses or polygons, in fractions of the frame, named; none: the whole frame'),
        }),
        annotations: read,
      },
      handle(async ({ id, module, areas }) => {
        if (!module) {
          const output = await api.post<OutputMeasures>(`/api/versions/${id}/output`, { areas: areas ?? [] });
          return json({
            units: 'luma: 0 black … 100 white; clipped/crushed: share of pixels at white/black; histogram: tenths',
            areas: output.areas,
          });
        }
        const recipe = await currentRecipe(api, id);
        const isKind = (MODULE_KINDS as readonly string[]).includes(module);
        const instance =
          isKind && !recipe.modules.some((m) => m.kind === module)
            ? MASKABLE_KINDS.includes(module as ModuleKind)
              ? module
              : (() => {
                  throw new ApiError(400, `${MODULE_TITLES[module as ModuleKind]} can't be measured`);
                })()
            : maskable(recipe, module).id;
        const measured = await api.post<MaskMeasures>(`/api/versions/${id}/measure`, { instance, areas: areas ?? [] });
        return json({
          measuredOn: inputOf(recipe, instance),
          units:
            'luminance and channels: EV from middle grey; saturation: 0 grey, skin ≈ 0.5–0.7, blue sky ≈ 1; hue: ' +
            'degrees, of the saturated pixels only (p5 above p95 wraps through 0)',
          areas: measured.areas,
        });
      }),
    );

    server.registerTool(
      'sharpness',
      {
        title: 'How sharp photos are',
        description:
          'Where photos are in focus and how sharp, from the focus map the loupe shows (measured once per photo, ' +
          'from its edges): for each photo, in each area (the whole frame if none; name the subject, the eyes…), ' +
          'the blur of its sharpest edges and where they are. To cull: compare the shots of a burst on the subject. ' +
          'Slow the first time for a photo (it is decoded), at most 30 photos.',
        inputSchema: z.object({
          ids: z.array(Uuid).min(1).max(30),
          areas: z
            .array(MeasureArea)
            .max(10)
            .optional()
            .describe('Rectangles, ellipses or polygons in fractions of the frame (view_photo with grid), named'),
        }),
        annotations: read,
      },
      handle(async ({ ids, areas }) => {
        const photos = [];
        for (const id of ids) {
          try {
            const [p, s] = await Promise.all([
              entry(api, id),
              api.post<VersionSharpness>(`/api/versions/${id}/sharpness`, { areas: areas ?? [] }),
            ]);
            photos.push({ id, filename: p.filename, areas: s.areas });
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            photos.push({ id, error: err.message });
          }
        }
        return json({
          units:
            'Blur is σ of the edges in sensor pixels, motion and focus alike (at 100 %: about 1 or less is sharp). ' +
            "inFocus: the share of the area's edges that sharp; p25 and median: their blur. Higher inFocus and lower " +
            'p25 is sharper. Noise makes a few sharp edges anywhere, so compare shots of the same subject (a burst) ' +
            'rather than judge one alone; as a rough guide, inFocus 0.2 or more with p25 near 1 is a sharp face, ' +
            'about 0.1 with p25 near 2 a soft one. edges: how many were measured (few: say less).',
          photos,
        });
      }),
    );
  }
}
