/** What the agents' tools share: input schemas, answers, and the calls they make (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import {
  COLOR_LABELS,
  FLAG_FILTERS,
  LIBRARY_SORTS,
  type FilterPreset,
  type LibrarySort,
  type InspectOverlay,
  type MergeResult,
  type Photo,
  type PhotoDetail,
  type TagBatchResult,
  type TagOperation,
} from '@rawtisserie/api';
import type { CallToolResult } from '@modelcontextprotocol/server';
import {
  BUILTIN_LUTS,
  BUILTIN_PRESETS,
  BUILTIN_STYLES,
  type EditParams,
  MASKABLE_KINDS,
  MODULE_KINDS,
  COPY_EXCLUDED,
  MODULE_TITLES,
  type Mask,
  type ModuleInstance,
  type ModuleKind,
  type UserLut,
  type Preset,
  MASK_OPS,
  SINGLE_INSTANCE_KINDS,
  addInstance,
  forPhoto,
} from '@rawtisserie/pipeline';
import sharp from 'sharp';
import { z } from 'zod';
import { type Api, ApiError, queryString } from '../api.ts';
import { PhotoFilters } from '../../photos/query.ts';

// ── Inputs ──────────────────────────────────────────────────────────────────

export const Uuid = z.uuid();
export const Ids = z.array(Uuid).min(1).max(500);

/**
 * How agents give each of the library's filters (`PhotoFilters`, under the library's own
 * names), as JSON rather than the query string's text. A filter the library gains
 * reaches agents without a change here (as text or a list, with its description); give
 * it a type here if it's a number or a choice.
 */
export const AGENT_FILTER_TYPES: { [K in keyof PhotoFilters]?: z.ZodType } = {
  q: z.string(),
  stem: z.array(z.string()),
  camera: z.array(z.string()),
  lens: z.array(z.string()),
  format: z.array(z.string()),
  tag: z.array(z.string()),
  notTag: z.array(z.string()),
  tagAny: z.array(z.string()),
  untagged: z.literal(true),
  ratingMin: z.number().int().min(0).max(5),
  rating: z.array(z.number().int().min(0).max(5)),
  flag: z.array(z.enum(FLAG_FILTERS)),
  colorLabel: z.array(z.enum(COLOR_LABELS)),
  isoMin: z.number(),
  isoMax: z.number(),
  focalMin: z.number(),
  focalMax: z.number(),
  apertureMin: z.number(),
  apertureMax: z.number(),
  from: z.string(),
  to: z.string(),
  edited: z.boolean(),
  severalVersions: z.literal(true),
  // By path too, unlike the library's: agents name collections.
  collection: z.array(z.string()),
  id: z.array(Uuid),
  import: z.array(Uuid),
};
/** Where agents give something else than the library takes. */
export const AGENT_FILTER_NOTES: { [K in keyof PhotoFilters]?: string } = {
  collection: 'Collections by path ("2024|Japan") or id, each with those under it; "none" for photos in none',
};
export const anyFilter = z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]);

/**
 * Strict: a filter under another name (`tags`, `collections`) would otherwise be dropped and
 * the search answer the whole library, which an agent can't tell from a match.
 */
export const Filters = z
  .strictObject(
    {
      ...Object.fromEntries(
        Object.entries(PhotoFilters.shape).map(([key, schema]) => [
          key,
          (AGENT_FILTER_TYPES[key as keyof PhotoFilters] ?? anyFilter)
            .optional()
            .describe(AGENT_FILTER_NOTES[key as keyof PhotoFilters] ?? schema.description ?? key),
        ]),
      ),
      savedSearch: z
        .string()
        .optional()
        .describe("One of the user's saved searches (list_saved_searches), by name: its filters, and those given here"),
    },
    {
      error: (issue) =>
        issue.code === 'unrecognized_keys'
          ? `No filter ${issue.keys.map((k) => `“${k}”`).join(', ')}: the filters are ${[
              ...Object.keys(PhotoFilters.shape),
              'savedSearch',
            ].join(', ')}`
          : undefined,
    },
  )
  .describe("Filters as in the library's sidebar, under its names: every one given must match");
export type Filters = { [key: string]: unknown; savedSearch?: string };

export const Target = z
  .object({
    ids: Ids.optional().describe('Versions by id'),
    filters: Filters.optional().describe('Or every version these filters match'),
  })
  .refine((t) => !!t.ids !== !!t.filters, 'Give either ids or filters');
export type Target = z.infer<typeof Target>;

export const SORTS = LIBRARY_SORTS.map((s) => s.value) as [LibrarySort, ...LibrarySort[]];

/** A position in the frame: fractions of its width and height (a little beyond it is allowed, for shapes). */
export const FramePoint = z.tuple([z.number().min(-1).max(2), z.number().min(-1).max(2)]);
export const Region = z
  .tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)])
  .refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, 'x1 > x0 and y1 > y0')
  .describe('[x0, y0, x1, y1] in fractions of the frame');

export const MASK_PARTS = ['mask', 'luminance', 'saturation', 'hue', 'red', 'green', 'blue', 'depth', 'sky'] as const;

export const Show = z
  .object({
    module: z.string().describe('A module instance id (get_photo), of a maskable kind'),
    part: z
      .enum(MASK_PARTS)
      .optional()
      .describe('The whole mask (the default), or one of its ranges alone; with values, what that range measures'),
    values: z
      .boolean()
      .optional()
      .describe("The values the part measures on the module's input, instead of where the mask applies"),
  })
  .describe(
    'Paint the mask over the photo, as the app does: where it applies in yellow; or with values, what a range ' +
      'measures on the module\'s input (the app\'s "show the module input"): luminance and each channel from black ' +
      "(−8 EV) to white or the channel's colour (+3 EV), saturation from grey (0) through rust (0.9) to red-orange " +
      "(2 and above), hue in its own colour, fading to grey where there is none; depth (the photo's, not the " +
      "module input's) from cream (nearest, 0) through rust (0.5) to dark blue (farthest, 1); sky (the photo's too) " +
      'from dark brown (not sky, 0) to sky blue (sky, 1)',
  );

export const Range = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .nullable()
  .describe('[a, b, c, d]: 0 below a, rising to 1 at b, 1 up to c, falling to 0 at d; null selects everything');
export const HueRange = z
  .tuple([
    z.number().min(0).max(360),
    z.number().min(0).max(360),
    z.number().min(0).max(360),
    z.number().min(0).max(360),
  ])
  .nullable()
  .describe(
    'Degrees [a, b, c, d] going round from a, so it may wrap through 0 (reds: [340, 355, 15, 30]); red ≈ 12, ' +
      'yellow ≈ 86, green ≈ 128, cyan ≈ 200, blue ≈ 266, magenta ≈ 320',
  );

export const MaskOpInput = z
  .enum(MASK_OPS)
  .optional()
  .describe(
    'How it combines with what the parts before it give: union (either), intersection (both), difference ' +
      '(the parts before it, less this one), exclusion (one or the other, not both). Ranges, depth and sky intersect by ' +
      'default, the rest unite; the first part is taken as it is',
  );
export const Feather = z
  .number()
  .min(0)
  .max(1)
  .optional()
  .describe("How far it fades out beyond its edge, in fractions of the frame's shorter side");
export const Opacity = z.number().min(0).max(1).optional();
/** What every part takes: how it combines, inverted, faded. */
const partFields = {
  op: MaskOpInput,
  invert: z.boolean().optional().describe('Selects where it would not'),
  opacity: Opacity.describe('Its selection times this (1 by default)'),
};
/** A shape's: its opacity is the shape's. */
const shapeFields = { ...partFields, opacity: Opacity.describe("The shape's opacity (1 by default)") };
const rangePart = <K extends string>(kind: K, range: typeof Range, what: string) =>
  z.object({
    type: z.literal(kind),
    range: range.unwrap().describe(`[a, b, c, d]: 0 below a, rising to 1 at b, 1 up to c, falling to 0 at d. ${what}`),
    ...partFields,
  });
export const PartInput = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ellipse'),
    center: FramePoint,
    size: z
      .tuple([z.number().min(0).max(3), z.number().min(0).max(3)])
      .describe("Width and height, in fractions of the frame's width and height (before rotation)"),
    rotation: z.number().optional().describe('Degrees, clockwise'),
    feather: Feather,
    ...shapeFields,
  }),
  z.object({
    type: z.literal('gradient'),
    from: FramePoint.describe('0 here and behind'),
    to: FramePoint.describe('1 here and beyond'),
    ...shapeFields,
  }),
  z.object({
    type: z.literal('polygon'),
    points: z.array(FramePoint).min(3).max(200).describe('Around the area, in order'),
    smooth: z.boolean().optional().describe('Smooth curves through the points (the default), or straight sides'),
    feather: Feather,
    ...shapeFields,
  }),
  z.object({
    type: z.literal('existing'),
    shape: z.string().describe('A shape of the mask already, by its id (get_mask): kept as it is'),
    op: MaskOpInput,
    invert: z.boolean().optional().describe('Selects where it would not (as it was by default)'),
  }),
  rangePart('luminance', Range, "EV from middle grey, measured on the module's input"),
  rangePart('saturation', Range, "0 grey, skin ≈ 0.5–0.7, blue sky ≈ 1, measured on the module's input"),
  rangePart(
    'hue',
    HueRange,
    'Degrees going round from a, so it may wrap through 0 (reds: [340, 355, 15, 30]); red ≈ 12, yellow ≈ 86, ' +
      "green ≈ 128, cyan ≈ 200, blue ≈ 266, magenta ≈ 320. Measured on the module's input",
  ),
  rangePart('red', Range, "EV from middle grey, measured on the module's input"),
  rangePart('green', Range, "EV from middle grey, measured on the module's input"),
  rangePart('blue', Range, "EV from middle grey, measured on the module's input"),
  rangePart(
    'depth',
    Range,
    "Distance from the camera, from the photo's depth map: 0 its nearest part, 1 its farthest. Spatial, not " +
      'measured on the module input; estimated the first time a photo needs it (seconds). See it with ' +
      "view_photo's show (part depth, values). Not on multiple exposure",
  ),
  rangePart(
    'sky',
    Range,
    "How surely each part of the photo is sky, from the photo's sky map: 0 not sky, 1 sky; soft at edges and " +
      'through branches. [0.3, 0.6, 1, 1] selects the sky, inverted all but it. Spatial, not measured on the module ' +
      "input; estimated the first time a photo needs it (seconds). See it with view_photo's show (part sky, values). " +
      'Not on multiple exposure',
  ),
  z.object({
    type: z.literal('mask'),
    module: z.string().describe("An earlier instance's id (of a maskable kind): its mask as it applies it"),
    ...partFields,
  }),
]);

export const MeasureArea = z.union([
  z.object({ name: z.string().max(100).optional(), rect: Region }),
  z.object({
    name: z.string().max(100).optional(),
    ellipse: z.object({
      center: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
      size: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
      rotation: z.number().optional(),
    }),
  }),
  z.object({
    name: z.string().max(100).optional(),
    polygon: z
      .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
      .min(3)
      .max(200),
  }),
]);

// ── Helpers ─────────────────────────────────────────────────────────────────

// Compact: it's read by a model, whose context it takes.
export const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
export const refused = (message: string): CallToolResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

/** A tool's callback, its refusals (the routes', or its own `ApiError`s) told to the agent. */
export function handle<A>(run: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await run(args);
    } catch (err) {
      if (err instanceof ApiError) return refused(err.message);
      throw err;
    }
  };
}

export interface Collection {
  id: string;
  parentId: string | null;
  name: string;
  photos: number;
}

/** The user's collections, each with its path ("2024|Japan"). */
export async function collections(api: Api) {
  const rows = await api.get<Collection[]>('/api/collections');
  const byId = new Map(rows.map((c) => [c.id, c]));
  const pathOf = (c: Collection): string => {
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    return parent ? `${pathOf(parent)}|${c.name}` : c.name;
  };
  return rows.map((c) => ({ ...c, path: pathOf(c) }));
}

export const collectionPaths = async (api: Api) => new Map((await collections(api)).map((c) => [c.id, c.path]));

export async function collectionIds(api: Api, refs: string[]): Promise<string[]> {
  if (refs.every((r) => r === 'none' || Uuid.safeParse(r).success)) return refs;
  const all = await collections(api);
  return refs.map((ref) => {
    if (ref === 'none' || Uuid.safeParse(ref).success) return ref;
    const found = all.find((c) => c.path.toLowerCase() === ref.toLowerCase());
    if (!found) throw new ApiError(404, `No collection “${ref}” (list_collections lists them)`);
    return found.id;
  });
}

/** The collection `ref` names (a path, "2024|Japan", or an id), which must exist. */
export async function findCollection(api: Api, ref: string) {
  const all = await collections(api);
  const found = all.find((c) => c.id === ref || c.path.toLowerCase() === ref.toLowerCase());
  if (!found) throw new ApiError(404, `No collection “${ref}” (list_collections lists them)`);
  return { found, all };
}

/** The collection at `ref` (a path or an id), its missing levels made; answers its id. */
export async function collectionAt(api: Api, ref: string): Promise<string> {
  if (Uuid.safeParse(ref).success) return (await findCollection(api, ref)).found.id;
  const all = await collections(api);
  let parentId: string | null = null;
  let path = '';
  for (const name of ref.split('|').map((n) => n.trim())) {
    path = path ? `${path}|${name}` : name;
    const found = all.find((c) => c.path.toLowerCase() === path.toLowerCase());
    parentId = found ? found.id : (await api.post<{ id: string }>('/api/collections', { name, parentId })).id;
  }
  return parentId!;
}

/** The library's query string for `filters` (a saved search's, with the others given). */
export async function filterQuery(api: Api, f: Filters): Promise<string> {
  const params = new URLSearchParams(f.savedSearch ? (await savedSearch(api, f.savedSearch)).query : '');
  for (const [key, value] of Object.entries(f)) {
    if (key === 'savedSearch' || value === undefined) continue;
    params.delete(key);
    const values = key === 'collection' ? await collectionIds(api, value as string[]) : [value].flat();
    for (const v of values) params.append(key, String(v));
  }
  return params.toString();
}

/** One of the user's saved searches, by name or id. */
export async function savedSearch(api: Api, ref: string): Promise<FilterPreset> {
  const { presets } = await api.get<{ presets: FilterPreset[] }>('/api/filter-presets');
  const found = presets.find((p) => p.id === ref || p.name.toLowerCase() === ref.toLowerCase());
  if (!found) throw new ApiError(404, `No saved search “${ref}” (list_saved_searches lists them)`);
  return found;
}

/** One of the user's LUTs, by name or id (its table's or its own). */
export async function ownLut(api: Api, ref: string): Promise<UserLut> {
  const { luts } = await api.get<{ luts: UserLut[] }>('/api/luts');
  const found = luts.filter((l) => l.id === ref || l.lutId === ref || l.name.toLowerCase() === ref.toLowerCase());
  if (!found.length)
    throw new ApiError(
      404,
      BUILTIN_LUTS.some((l) => l.id === ref || l.name === ref)
        ? `“${ref}” is built in: it can't change`
        : `No LUT “${ref}” of yours (list_luts)`,
    );
  if (found.length > 1) throw new ApiError(400, `Several LUTs are called “${ref}”: give the id`);
  return found[0]!;
}

/** The routes' `Target`. */
export async function apiTarget(api: Api, target: Target) {
  return target.ids ? { ids: target.ids } : { filter: await filterQuery(api, target.filters!), except: [] };
}

/** The ids of a target's versions (for what's done one version at a time: edits). */
export async function targetIds(api: Api, target: Target, max: number): Promise<string[]> {
  const ids = target.ids ?? (await api.post<{ ids: string[] }>('/api/versions/ids', await apiTarget(api, target))).ids;
  if (ids.length > max)
    throw new ApiError(400, `That's ${ids.length} photos: at most ${max} at once (narrow the filters)`);
  return ids;
}

export const DryRun = z.boolean().optional().describe('Answer what it would change, changing nothing');

/** Each level of the user's tags, with its photos in the library and in the trash (and saved tags no photo has). */
export async function tagCounts(api: Api) {
  const { levels, own } = await api.get<{
    levels: { value: string; photos: number; trashed: number }[];
    own: { tag: string }[];
  }>('/api/tags/manage');
  const counts = new Map(levels.map((l) => [l.value, { photos: l.photos, trashedPhotos: l.trashed }]));
  for (const { tag } of own) if (!counts.has(tag)) counts.set(tag, { photos: 0, trashedPhotos: 0 });
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([tag, n]) => ({ tag, ...n }));
}

/** Tag operations, all or nothing (`/api/tags/batch`): refused, saying why, if one can't be done. */
export async function tagBatch(api: Api, operations: TagOperation[], dryRun: boolean | undefined) {
  const result = await api.post<TagBatchResult>('/api/tags/batch', { operations, dryRun: !!dryRun });
  const conflicts = result.operations.flatMap((o, i) => (o.conflict ? [{ operation: i + 1, ...o }] : []));
  if (conflicts.length && !dryRun)
    return refused(
      `Nothing was changed: ${conflicts.map((c) => `operation ${c.operation} (${c.op} “${c.from}”): ${c.conflict}`).join('; ')}`,
    );
  const total = (key: 'photos' | 'trashedPhotos') => result.operations.reduce((n, o) => n + o[key], 0);
  return json({
    ...(dryRun && {
      dryRun: conflicts.length ? 'nothing was changed; the conflicts would stop it' : 'nothing was changed',
    }),
    operations: result.operations,
    // A photo changed by several operations counts for each.
    total: { photos: total('photos'), trashedPhotos: total('trashedPhotos') },
  });
}

/** One tag operation, answered as its own result. */
export async function tagOperation(api: Api, operation: TagOperation, dryRun: boolean | undefined) {
  const result = await api.post<TagBatchResult>('/api/tags/batch', { operations: [operation], dryRun: !!dryRun });
  const [done] = result.operations;
  if (done!.conflict) return refused(done!.conflict);
  return json({
    ...(dryRun && { dryRun: 'nothing was changed' }),
    photos: done!.photos,
    trashedPhotos: done!.trashedPhotos,
  });
}

/** A version as an agent reads it in a list: what tells photos apart, without the URLs. */
/** What `search_photos` answers with `compact`: what curating and pairing photos needs. */
export function compactBrief(p: Photo) {
  return {
    id: p.id,
    filename: p.filename,
    ...(p.versionCount > 1 && { photoId: p.photoId, version: `${p.versionIndex} of ${p.versionCount}` }),
    capturedAt: p.capturedAt,
    rating: p.rating,
    flag: p.flag,
    colorLabel: p.colorLabel,
    tags: p.tags,
  };
}

export function brief(p: Photo, paths?: Map<string, string>) {
  return {
    id: p.id,
    filename: p.filename,
    ...(p.versionCount > 1 && {
      photoId: p.photoId,
      version: `${p.versionIndex} of ${p.versionCount}`,
      versionName: p.versionName,
    }),
    capturedAt: p.capturedAt,
    camera: [p.cameraMake, p.cameraModel].filter(Boolean).join(' ') || null,
    lens: p.lens,
    exposure: {
      iso: p.iso,
      shutter: p.exposureTime && (p.exposureTime < 1 ? `1/${Math.round(1 / p.exposureTime)}` : `${p.exposureTime}s`),
      aperture: p.fNumber && `f/${p.fNumber}`,
      focalLength: p.focalLength && `${p.focalLength}mm`,
    },
    size: p.width && p.height ? `${p.width}×${p.height}` : null,
    rating: p.rating,
    flag: p.flag,
    colorLabel: p.colorLabel,
    tags: p.tags,
    title: p.title,
    description: p.description,
    collection: p.collectionId && (paths?.get(p.collectionId) ?? p.collectionId),
    edited: p.edited,
    render: p.renderStatus,
  };
}

/** One version's library entry (a list filtered by its id: lighter than its details). */
export async function entry(api: Api, id: string): Promise<Photo> {
  const { versions } = await api.get<{ versions: Photo[] }>(`/api/versions?${queryString({ id, limit: 1 })}`);
  if (!versions[0]) throw new ApiError(404, 'Photo not found');
  return versions[0];
}

/** Its preview as JPEG, `size` px on the long side, or null when it isn't rendered. */
export async function image(api: Api, id: string, size: number) {
  const render = await api.bytes(`/api/versions/${id}/render/preview`);
  if (!render) return null;
  const jpeg = await sharp(render.body)
    .resize(size, size, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { type: 'image' as const, data: jpeg.toString('base64'), mimeType: 'image/jpeg' };
}

/** A render of the current recipe by the zoom worker (a region, a mask overlay, a grid), as JPEG. */
export async function inspectView(
  api: Api,
  id: string,
  view: {
    size?: number;
    region?: [number, number, number, number];
    overlay?: InspectOverlay;
    grid?: boolean;
    focus?: boolean;
    step?: number;
  },
) {
  const res = await api.bytes(`/api/versions/${id}/view`, { size: 1024, ...view });
  if (!res) throw new ApiError(404, 'Photo not found');
  return { type: 'image' as const, data: res.body.toString('base64'), mimeType: 'image/jpeg' };
}

/** The instance `module` names, which must be of a maskable kind. */
export function maskable(recipe: EditParams, module: string): ModuleInstance {
  const m =
    recipe.modules.find((x) => x.id === module) ??
    ((MODULE_KINDS as readonly string[]).includes(module) ? recipe.modules.find((x) => x.kind === module) : undefined);
  if (!m) throw new ApiError(404, `No module “${module}” in this photo's recipe (get_photo lists them)`);
  if (!MASKABLE_KINDS.includes(m.kind)) throw new ApiError(400, `${MODULE_TITLES[m.kind]} can't be masked`);
  return m;
}

/** The current recipe of a version (its history's current entry). */
export async function currentRecipe(api: Api, id: string): Promise<EditParams> {
  const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
  if (!d.editParams)
    throw new ApiError(
      409,
      'No recipe yet: the version shows its original, or its first render (which makes it) is still running. ' +
        'set_module or set_mask start editing it',
    );
  return d.editParams;
}

/** A mask's settings as an agent reads them, its shapes by id and type (get_mask places them). */
export function maskBrief(mask: Mask, recipe: EditParams) {
  const { parts, ...rest } = mask;
  return {
    ...rest,
    parts: parts.map(({ op, invert, opacity, ...p }) => ({
      ...(p.kind === 'shape'
        ? { type: recipe.shapes?.[p.shape]?.type ?? 'missing', shape: p.shape }
        : p.kind === 'raster'
          ? { type: 'mask', module: p.source }
          : { type: p.kind, range: p.range }),
      op,
      invert,
      opacity,
    })),
  };
}

export const RENDER_WAIT_MS = 90_000;

/** Wait for a version's render after an edit; its library entry once it's done (or still pending). */
export async function rendered(api: Api, id: string): Promise<Photo> {
  const until = Date.now() + RENDER_WAIT_MS;
  for (;;) {
    const p = await entry(api, id);
    if (p.renderStatus !== 'pending' || Date.now() > until) return p;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** What an edit result shows: the photo rendered (when there's one), and how it went. */
export async function afterEdit(api: Api, ids: string[], outcome: Record<string, unknown>): Promise<CallToolResult> {
  if (ids.length !== 1) return json(outcome);
  const p = await rendered(api, ids[0]!);
  const shown = p.renderStatus === 'ready' ? await image(api, p.id, 1024) : null;
  const render =
    p.renderStatus === 'pending'
      ? 'still rendering: view_photo shows it once done'
      : p.renderStatus === 'failed'
        ? `the render failed: ${p.renderError}`
        : 'rendered';
  return {
    content: [{ type: 'text', text: JSON.stringify({ ...outcome, render }) }, ...(shown ? [shown] : [])],
  };
}

export interface CurrentRecipe {
  id: string;
  historyEnd: number;
  revision: number;
  recipe: EditParams;
  imageFormat: string | null;
}

/**
 * Append a history entry to each version, its recipe changed by `change` (as the
 * library's batch edits do: undone entries are dropped). A version edited meanwhile is
 * read again and retried; one it doesn't change is left alone.
 */
export async function editRecipes(
  api: Api,
  ids: string[],
  /** The entries' label, or a function giving it once `change` has run (it may tell what changed). */
  label: string | (() => string),
  change: (recipe: EditParams, current: CurrentRecipe) => EditParams,
) {
  const outcome = {
    edited: [] as string[],
    unchanged: [] as string[],
    notReady: [] as string[],
    failed: [] as string[],
  };
  for (let i = 0; i < ids.length; i += 25) {
    let pending = ids.slice(i, i + 25);
    for (let attempt = 0; attempt < 3 && pending.length; attempt++) {
      const { versions, notReady } = await api.post<{ versions: CurrentRecipe[]; notReady: string[] }>(
        '/api/versions/recipes',
        { ids: pending },
      );
      outcome.notReady.push(...notReady);
      const found = new Set([...versions.map((v) => v.id), ...notReady]);
      outcome.failed.push(...pending.filter((id) => !found.has(id)));
      const changes = [];
      for (const v of versions) {
        const recipe = forPhoto(change(v.recipe, v), v);
        if (JSON.stringify(recipe) === JSON.stringify(v.recipe)) {
          outcome.unchanged.push(v.id);
          continue;
        }
        const end = v.historyEnd + 1;
        changes.push({
          id: v.id,
          baseRevision: v.revision,
          ops: [
            {
              type: 'splice',
              from: end,
              entries: [{ label: typeof label === 'string' ? label : label(), recipe }],
              end,
            },
          ],
        });
      }
      if (!changes.length) {
        pending = [];
        break;
      }
      const result = await api.post<{ applied: { id: string }[]; conflicts: string[] }>('/api/versions/history', {
        changes,
      });
      outcome.edited.push(...result.applied.map((a) => a.id));
      pending = result.conflicts;
    }
    outcome.failed.push(...pending);
  }
  return outcome;
}

/** The user's presets and styles, and the built-in ones. */
export async function allPresets(api: Api): Promise<Preset[]> {
  const { presets } = await api.get<{ presets: Preset[] }>('/api/presets');
  return [...presets, ...BUILTIN_PRESETS, ...BUILTIN_STYLES];
}

export function findPreset(all: Preset[], ref: string, type: Preset['type'], kind?: ModuleKind): Preset {
  const byId = all.find((p) => p.type === type && p.id === ref);
  if (byId) return byId;
  const named = all.filter(
    (p) => p.type === type && p.name.toLowerCase() === ref.toLowerCase() && (!kind || p.moduleKind === kind),
  );
  const what = type === 'style' ? 'style' : 'preset';
  if (!named.length) throw new ApiError(404, `No ${what} “${ref}” (list_presets lists them)`);
  if (named.length > 1)
    throw new ApiError(
      400,
      `Several presets are called “${ref}”: give its module, or its id (${named.map((p) => p.id).join(', ')})`,
    );
  return named[0]!;
}

/**
 * The instance `module` names in `recipe` (an instance id, or a kind: its first
 * instance, which editing adds if missing), or a new one of its kind after the others.
 */
export function resolveInstance(recipe: EditParams, module: string, newInstance?: boolean) {
  const byKind = (MODULE_KINDS as readonly string[]).includes(module);
  const kind = byKind ? (module as ModuleKind) : recipe.modules.find((m) => m.id === module)?.kind;
  if (!kind) throw new ApiError(404, `No module “${module}” in this photo's recipe (get_photo lists them)`);
  let instanceId = byKind ? (recipe.modules.find((m) => m.kind === kind)?.id ?? kind) : module;
  let next = recipe;
  if (newInstance) {
    if (SINGLE_INSTANCE_KINDS.includes(kind))
      throw new ApiError(400, `${MODULE_TITLES[kind]} has one instance at most`);
    const last = recipe.modules.filter((m) => m.kind === kind).at(-1);
    if (last) {
      next = addInstance(recipe, last.id);
      instanceId = next.modules.find((m) => m.kind === kind && !recipe.modules.includes(m))!.id;
    }
  }
  return { kind, instanceId, recipe: next };
}

/**
 * The instances of `recipe` that `refs` name (instance ids, or kinds: all their
 * instances), in pipeline order; by default the enabled ones but those that belong to
 * their image (`COPY_EXCLUDED`: crop, retouch, lens), as the developer's copy does.
 */
export function pickInstances(recipe: EditParams, refs: string[] | undefined): ModuleInstance[] {
  if (!refs?.length) return recipe.modules.filter((m) => m.enabled && !COPY_EXCLUDED.includes(m.kind));
  for (const ref of refs)
    if (!recipe.modules.some((m) => m.id === ref || m.kind === ref))
      throw new ApiError(404, `No module “${ref}” in this photo's recipe (get_photo lists them)`);
  return recipe.modules.filter((m) => refs.includes(m.id) || refs.includes(m.kind));
}

/** The recipe's instances in the order they run: fixed by kind (`MODULE_KINDS`), whatever their place in the list. */
export function processingOrder(recipe: EditParams): ModuleInstance[] {
  const rank = (m: ModuleInstance) => MODULE_KINDS.indexOf(m.kind);
  return recipe.modules
    .map((m, i) => [m, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([m]) => m);
}

/**
 * What instance `id`'s input is (what its mask and measures read): the output of the
 * enabled instances that run before it, said in words.
 */
export function inputOf(recipe: EditParams, id: string): string {
  const order = processingOrder(recipe);
  const at = order.findIndex((m) => m.id === id);
  const kind = at >= 0 ? order[at]!.kind : (id as ModuleKind);
  const before = (
    at >= 0 ? order.slice(0, at) : order.filter((m) => MODULE_KINDS.indexOf(m.kind) <= MODULE_KINDS.indexOf(kind))
  )
    .filter((m) => m.enabled)
    .map((m) => m.id);
  const notes = [
    kind === 'multipleExposure' && 'this photo alone, before the other one is blended in',
    MODULE_KINDS.indexOf(kind) <= MODULE_KINDS.indexOf('exposure') &&
      'colours as shot, before colour calibration (white balance, channel mixer)',
    MODULE_KINDS.indexOf(kind) < MODULE_KINDS.indexOf('filmic') &&
      'scene-referred, before filmic maps it to the display',
  ].filter(Boolean);
  return `${id}'s input: the photo after ${before.join(', ') || 'none of its modules'}${notes.length ? `; ${notes.join('; ')}` : ''}`;
}

/** An instance as an agent reads it. */
export function instanceBrief(m: ModuleInstance, recipe: EditParams) {
  const same = recipe.modules.filter((o) => o.kind === m.kind);
  return {
    id: m.id,
    kind: m.kind,
    title:
      MODULE_TITLES[m.kind] + (same.length > 1 ? ` ${same.indexOf(m) + 1}` : '') + (m.label ? ` (${m.label})` : ''),
    enabled: m.enabled,
    params: m.params,
    ...(m.mask && { mask: maskBrief(m.mask, recipe) }),
    ...(m.autoTune && { autoTunePending: true }),
  };
}

/** A parameter in a history label: its value when it's one number or word, else its name alone. */
export const changed = (key: string, value: unknown) =>
  value === null || typeof value === 'object' ? key : `${key} ${short(value)}`;

export const short = (value: unknown) => {
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}…` : text;
};

// ── Imports and merges ──────────────────────────────────────────────────────

/** What `start_import` gives each file, or all of them. */
export const ImportFields = {
  collection: z
    .string()
    .min(1)
    .optional()
    .describe('The collection it goes to, by path ("2024|Sweden"): made if missing'),
  tags: z.array(z.string()).max(100).optional().describe('Tags it gets: paths, levels separated by "|"'),
  rating: z.number().int().min(0).max(5).optional(),
  label: z.enum(COLOR_LABELS).optional(),
  flag: z.enum(['picked', 'rejected']).optional(),
};

export const LeaveTags = z
  .array(z.string())
  .max(100)
  .optional()
  .describe(
    'Tags not to carry over, each with those under it: a workflow tag that asked for the RAW ' +
      '("workflows|need-raw", or "workflows")',
  );

/** A merge's answer as an agent reads it: file names, what changes, collections by path. */
export function mergeBrief(result: MergeResult, paths: Map<string, string>) {
  const edited = result.pairs.filter((p) => p.sourceEdited);
  return {
    ...(result.dryRun && { dryRun: 'nothing was changed' }),
    ...(!result.dryRun && { merged: result.applied }),
    ...(!result.dryRun &&
      !result.applied &&
      result.refused.length && { why: 'Nothing was merged: the refused pairs stop it (leave them out)' }),
    pairs: result.pairs.map((p) => ({
      source: p.source,
      target: p.target,
      changes: {
        ...p.changes,
        ...(p.changes.collectionId && {
          collectionId: undefined,
          collection: paths.get(p.changes.collectionId) ?? p.changes.collectionId,
        }),
      },
    })),
    ...(result.refused.length && { refused: result.refused }),
    ...(result.unpaired.length && { unpaired: result.unpaired }),
    ...(edited.length && {
      editsLeftBehind: edited.map((p) => p.source.filename),
      note: "These images had edits: a JPEG's recipe doesn't carry over to its RAW",
    }),
  };
}

export interface OpenUpload {
  id: string;
  filename: string;
  size: number;
  offset: number;
  replaces: string | null;
}

/** `GET /api/uploads`: an import's uploads not taken in yet, and its merges still waiting. */
export interface ImportUploads {
  uploads: OpenUpload[];
  merges: { source: string; target: string; renderStatus: string }[];
}

/**
 * `finish_import` answers before clients give up on a call (claude.ai's timed out on 39
 * RAW files): it takes files in for `TAKE_IN_MS`, then waits for renders to merge until
 * `FINISH_MS`. What's left is for the next call.
 */
export const TAKE_IN_MS = 25_000;
export const FINISH_MS = 40_000;

/** Most versions an edit tool changes at once. */
export const MAX_EDITED = 200;
/** An edit's answer from `editRecipes`' outcome. */
export const editResult = (outcome: Awaited<ReturnType<typeof editRecipes>>) => ({
  edited: outcome.edited.length,
  ...(outcome.unchanged.length && { unchanged: outcome.unchanged.length }),
  ...(outcome.notReady.length && { notReadyYet: outcome.notReady }),
  ...(outcome.failed.length && { failed: outcome.failed, why: 'edited elsewhere meanwhile, or gone' }),
});

/** Move a version's history by `delta` entries (undo: negative). */
export async function moveHistory(api: Api, id: string, delta: number): Promise<CallToolResult> {
  const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
  const end = Math.max(0, Math.min(d.history.length, d.historyEnd + delta));
  if (end === d.historyEnd) return refused(delta < 0 ? 'Nothing to undo: this is the original' : 'Nothing to redo');
  await api.post(`/api/versions/${id}/history`, { ops: [{ type: 'goto', end }], baseRevision: d.revision });
  const at = d.history.find((h) => h.seq === end);
  return afterEdit(api, [id], { historyAt: end, current: at?.label ?? 'the original' });
}
