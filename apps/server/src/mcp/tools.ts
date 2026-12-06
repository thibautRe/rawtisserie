/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import {
  COLOR_LABELS,
  FLAG_FILTERS,
  LIBRARY_SORTS,
  MAX_FILTER_IDS,
  type CurateBatchResult,
  type FilterPreset,
  type LibrarySort,
  type Facets,
  type InspectOverlay,
  type MaskMeasures,
  type MergeRequest,
  type MergeResult,
  type OutputMeasures,
  type Photo,
  type PhotoDetail,
  type TagBatchResult,
  type TagOperation,
  type TokenScope,
  type TrashPage,
  type VersionFrame,
  type VersionSharpness,
} from '@rawtisserie/api';
import { randomUUID } from 'node:crypto';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import {
  AUTO_TUNE_KINDS,
  BUILTIN_LUTS,
  BUILTIN_PRESETS,
  BLEND_MODES,
  BUILTIN_STYLES,
  type DrawnShape,
  type EditParams,
  MASKABLE_KINDS,
  SOURCE_MASK_KINDS,
  MODULE_KINDS,
  COPY_EXCLUDED,
  MODULE_TITLES,
  type Mask,
  type ModuleInstance,
  type ModuleKind,
  type UserLut,
  PRESET_GROUPS,
  PRESET_KINDS,
  type Preset,
  SHAPE_OPS,
  SINGLE_INSTANCE_KINDS,
  addInstance,
  applyPresetToRecipe,
  applyStyle,
  canAppendPreset,
  defaultRecipe,
  defaultModuleParams,
  forPhoto,
  freshShapeId,
  modulePresetPayload,
  normalizeEditParams,
  rasterSources,
  removeMask,
  sortedShapes,
  styleFromRecipe,
  updateInstance,
  updateMask,
} from '@rawtisserie/pipeline';
import { lensfun } from '@rawtisserie/pipeline/node';
import sharp from 'sharp';
import { z } from 'zod';
import { type Api, ApiError, queryString } from './api.ts';
import { type AgentShape, toAgentShape, toRecipeShape } from './masks.ts';
import { describeModule } from './modules.ts';
import { PhotoFilters, SortSeed } from '../photos/query.ts';
import { CurateEntrySchema, MAX_CURATE } from '../photos/curate.ts';
import { BulkPatchFields, CurationFields, VersionPatch } from '../photos/routes.ts';
import { agentFields, agentLabel, cropTo, difference } from './values.ts';

export const INSTRUCTIONS = `RAWtisserie is a photo library and RAW developer. Its library lists versions of photos
(a photo can have several versions, each with its own curation and edits); a version's id is what tools take as "id".
Find photos with search_photos (filters as in the library's sidebar) and look at them with view_photo.
Tags are paths whose levels are separated by "|" ("People|Alice"); collections are folders, given by path too ("2024|Japan").
Edits are a recipe: a list of module instances (exposure, filmic, colour balance…), each with parameters. Every edit
is a history entry the user can undo in the app. Read describe_module before setting a module's parameters.
Actions on many photos can take a filter instead of ids: they then apply to every photo it matches, so check the count
with search_photos first.
Local edits use masks (set_mask): shapes placed in the frame you see (fractions of its width and height: view_photo with
grid shows them, and a region zooms in), and ranges of luminance, saturation, hue or colour channels measured on the
module's input. Measure an area with measure_photo, or look at a channel with view_photo's show, to choose the ranges;
edge-aware feathering makes a rough shape follow the subject's edges. Check the mask with view_photo's show before
judging the edit.
Modules always run in this order, whatever their place in a list: raw denoise, multiple exposure, retouch, lens,
geometry (crop), diffuse, contrast equalizer, glow, exposure, colour calibration (white balance, channel mixer), colour
balance, colour primaries, tone curve, filmic (tone mapping to the display), LUT. A module's mask and measures read its
input, what the modules before it made: before colour calibration, colours are as shot; a mask can only reuse the mask
of a module that runs earlier. To try a look without touching a photo, duplicate it first (create_version).
Some looks have no module of their own: a vignette is the built-in Vignette preset of exposure (list_presets), halation
is glow with a red hue, a split-tone is colour balance's per-range mixers or tone curves. Crop with set_crop, and compare
a change with view_photo's compare.
To show the user something in the app, give them a link: search_photos and library_overview answer one to the library
with their filters, get_photo one to the photo selected in the library and one to it in the developer. To point at a
photo among filtered ones, add "&selected=<its id>" to the filters' link. Users want to open the photos you tell them
about: whenever you name photos, link each one (or the search showing them), rather than giving only file names.`;

// ── Inputs ──────────────────────────────────────────────────────────────────

const Uuid = z.uuid();
const Ids = z.array(Uuid).min(1).max(500);

/**
 * How agents give each of the library's filters (`PhotoFilters`, under the library's own
 * names), as JSON rather than the query string's text. A filter the library gains
 * reaches agents without a change here (as text or a list, with its description); give
 * it a type here if it's a number or a choice.
 */
const AGENT_FILTER_TYPES: { [K in keyof PhotoFilters]?: z.ZodType } = {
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
const AGENT_FILTER_NOTES: { [K in keyof PhotoFilters]?: string } = {
  collection: 'Collections by path ("2024|Japan") or id, each with those under it; "none" for photos in none',
};
const anyFilter = z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]);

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
type Filters = { [key: string]: unknown; savedSearch?: string };

const Target = z
  .object({
    ids: Ids.optional().describe('Versions by id'),
    filters: Filters.optional().describe('Or every version these filters match'),
  })
  .refine((t) => !!t.ids !== !!t.filters, 'Give either ids or filters');
type Target = z.infer<typeof Target>;

const SORTS = LIBRARY_SORTS.map((s) => s.value) as [LibrarySort, ...LibrarySort[]];

/** A position in the frame: fractions of its width and height (a little beyond it is allowed, for shapes). */
const FramePoint = z.tuple([z.number().min(-1).max(2), z.number().min(-1).max(2)]);
const Region = z
  .tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)])
  .refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, 'x1 > x0 and y1 > y0')
  .describe('[x0, y0, x1, y1] in fractions of the frame');

const MASK_PARTS = ['mask', 'luminance', 'saturation', 'hue', 'red', 'green', 'blue'] as const;

const Show = z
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
      '(2 and above), hue in its own colour, fading to grey where there is none',
  );

const Range = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .nullable()
  .describe('[a, b, c, d]: 0 below a, rising to 1 at b, 1 up to c, falling to 0 at d; null selects everything');
const HueRange = z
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

const ShapeOpInput = z
  .enum(SHAPE_OPS)
  .optional()
  .describe('How it combines with the shapes before it: union (the default), intersection, difference, exclusion');
const Feather = z
  .number()
  .min(0)
  .max(1)
  .optional()
  .describe("How far it fades out beyond its edge, in fractions of the frame's shorter side");
const Opacity = z.number().min(0).max(1).optional();
const ShapeInput = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ellipse'),
    center: FramePoint,
    size: z
      .tuple([z.number().min(0).max(3), z.number().min(0).max(3)])
      .describe("Width and height, in fractions of the frame's width and height (before rotation)"),
    rotation: z.number().optional().describe('Degrees, clockwise'),
    feather: Feather,
    opacity: Opacity,
    op: ShapeOpInput,
  }),
  z.object({
    type: z.literal('gradient'),
    from: FramePoint.describe('0 here and behind'),
    to: FramePoint.describe('1 here and beyond'),
    opacity: Opacity,
    op: ShapeOpInput,
  }),
  z.object({
    type: z.literal('polygon'),
    points: z.array(FramePoint).min(3).max(200).describe('Around the area, in order'),
    smooth: z.boolean().optional().describe('Smooth curves through the points (the default), or straight sides'),
    feather: Feather,
    opacity: Opacity,
    op: ShapeOpInput,
  }),
  z.object({
    type: z.literal('mask'),
    module: z.string().describe("An earlier instance's id (of a maskable kind): its mask as it applies it"),
    invert: z.boolean().optional(),
    opacity: Opacity,
    op: ShapeOpInput,
  }),
  z.object({
    type: z.literal('existing'),
    shape: z.string().describe('A shape of the mask already, by its id (get_mask): kept as it is'),
    op: ShapeOpInput,
  }),
]);

const MeasureArea = z.union([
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
const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const refused = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

/** A tool's callback, its refusals (the routes', or its own `ApiError`s) told to the agent. */
function handle<A>(run: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await run(args);
    } catch (err) {
      if (err instanceof ApiError) return refused(err.message);
      throw err;
    }
  };
}

interface Collection {
  id: string;
  parentId: string | null;
  name: string;
  photos: number;
}

/** The user's collections, each with its path ("2024|Japan"). */
async function collections(api: Api) {
  const rows = await api.get<Collection[]>('/api/collections');
  const byId = new Map(rows.map((c) => [c.id, c]));
  const pathOf = (c: Collection): string => {
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    return parent ? `${pathOf(parent)}|${c.name}` : c.name;
  };
  return rows.map((c) => ({ ...c, path: pathOf(c) }));
}

const collectionPaths = async (api: Api) => new Map((await collections(api)).map((c) => [c.id, c.path]));

async function collectionIds(api: Api, refs: string[]): Promise<string[]> {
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
async function findCollection(api: Api, ref: string) {
  const all = await collections(api);
  const found = all.find((c) => c.id === ref || c.path.toLowerCase() === ref.toLowerCase());
  if (!found) throw new ApiError(404, `No collection “${ref}” (list_collections lists them)`);
  return { found, all };
}

/** The collection at `ref` (a path or an id), its missing levels made; answers its id. */
async function collectionAt(api: Api, ref: string): Promise<string> {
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
async function filterQuery(api: Api, f: Filters): Promise<string> {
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
async function savedSearch(api: Api, ref: string): Promise<FilterPreset> {
  const { presets } = await api.get<{ presets: FilterPreset[] }>('/api/filter-presets');
  const found = presets.find((p) => p.id === ref || p.name.toLowerCase() === ref.toLowerCase());
  if (!found) throw new ApiError(404, `No saved search “${ref}” (list_saved_searches lists them)`);
  return found;
}

/** One of the user's LUTs, by name or id (its table's or its own). */
async function ownLut(api: Api, ref: string): Promise<UserLut> {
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
async function apiTarget(api: Api, target: Target) {
  return target.ids ? { ids: target.ids } : { filter: await filterQuery(api, target.filters!), except: [] };
}

/** The ids of a target's versions (for what's done one version at a time: edits). */
async function targetIds(api: Api, target: Target, max: number): Promise<string[]> {
  const ids = target.ids ?? (await api.post<{ ids: string[] }>('/api/versions/ids', await apiTarget(api, target))).ids;
  if (ids.length > max)
    throw new ApiError(400, `That's ${ids.length} photos: at most ${max} at once (narrow the filters)`);
  return ids;
}

const DryRun = z.boolean().optional().describe('Answer what it would change, changing nothing');

/** Each level of the user's tags, with its photos in the library and in the trash (and saved tags no photo has). */
async function tagCounts(api: Api) {
  const { levels, own } = await api.get<{
    levels: { value: string; photos: number; trashed: number }[];
    own: { tag: string }[];
  }>('/api/tags/manage');
  const counts = new Map(levels.map((l) => [l.value, { photos: l.photos, trashedPhotos: l.trashed }]));
  for (const { tag } of own) if (!counts.has(tag)) counts.set(tag, { photos: 0, trashedPhotos: 0 });
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([tag, n]) => ({ tag, ...n }));
}

/** Tag operations, all or nothing (`/api/tags/batch`): refused, saying why, if one can't be done. */
async function tagBatch(api: Api, operations: TagOperation[], dryRun: boolean | undefined) {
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
async function tagOperation(api: Api, operation: TagOperation, dryRun: boolean | undefined) {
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
function compactBrief(p: Photo) {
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

function brief(p: Photo, paths?: Map<string, string>) {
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
async function entry(api: Api, id: string): Promise<Photo> {
  const { versions } = await api.get<{ versions: Photo[] }>(`/api/versions?${queryString({ id, limit: 1 })}`);
  if (!versions[0]) throw new ApiError(404, 'Photo not found');
  return versions[0];
}

/** Its preview as JPEG, `size` px on the long side, or null when it isn't rendered. */
async function image(api: Api, id: string, size: number) {
  const render = await api.bytes(`/api/versions/${id}/render/preview`);
  if (!render) return null;
  const jpeg = await sharp(render.body)
    .resize(size, size, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { type: 'image' as const, data: jpeg.toString('base64'), mimeType: 'image/jpeg' };
}

/** A render of the current recipe by the zoom worker (a region, a mask overlay, a grid), as JPEG. */
async function inspectView(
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
function maskable(recipe: EditParams, module: string): ModuleInstance {
  const m =
    recipe.modules.find((x) => x.id === module) ??
    ((MODULE_KINDS as readonly string[]).includes(module) ? recipe.modules.find((x) => x.kind === module) : undefined);
  if (!m) throw new ApiError(404, `No module “${module}” in this photo's recipe (get_photo lists them)`);
  if (!MASKABLE_KINDS.includes(m.kind)) throw new ApiError(400, `${MODULE_TITLES[m.kind]} can't be masked`);
  return m;
}

/** The current recipe of a version (its history's current entry). */
async function currentRecipe(api: Api, id: string): Promise<EditParams> {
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
function maskBrief(mask: Mask, recipe: EditParams) {
  const { drawn, ...rest } = mask;
  return {
    ...rest,
    shapes: drawn.map((d) => ({ shape: d.shape, op: d.op, type: recipe.shapes?.[d.shape]?.type ?? 'missing' })),
  };
}

const RENDER_WAIT_MS = 90_000;

/** Wait for a version's render after an edit; its library entry once it's done (or still pending). */
async function rendered(api: Api, id: string): Promise<Photo> {
  const until = Date.now() + RENDER_WAIT_MS;
  for (;;) {
    const p = await entry(api, id);
    if (p.renderStatus !== 'pending' || Date.now() > until) return p;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** What an edit result shows: the photo rendered (when there's one), and how it went. */
async function afterEdit(api: Api, ids: string[], outcome: Record<string, unknown>): Promise<CallToolResult> {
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

interface CurrentRecipe {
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
async function editRecipes(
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
async function allPresets(api: Api): Promise<Preset[]> {
  const { presets } = await api.get<{ presets: Preset[] }>('/api/presets');
  return [...presets, ...BUILTIN_PRESETS, ...BUILTIN_STYLES];
}

function findPreset(all: Preset[], ref: string, type: Preset['type'], kind?: ModuleKind): Preset {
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
function resolveInstance(recipe: EditParams, module: string, newInstance?: boolean) {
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
function pickInstances(recipe: EditParams, refs: string[] | undefined): ModuleInstance[] {
  if (!refs?.length) return recipe.modules.filter((m) => m.enabled && !COPY_EXCLUDED.includes(m.kind));
  for (const ref of refs)
    if (!recipe.modules.some((m) => m.id === ref || m.kind === ref))
      throw new ApiError(404, `No module “${ref}” in this photo's recipe (get_photo lists them)`);
  return recipe.modules.filter((m) => refs.includes(m.id) || refs.includes(m.kind));
}

/** The recipe's instances in the order they run: fixed by kind (`MODULE_KINDS`), whatever their place in the list. */
function processingOrder(recipe: EditParams): ModuleInstance[] {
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
function inputOf(recipe: EditParams, id: string): string {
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
function instanceBrief(m: ModuleInstance, recipe: EditParams) {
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
const changed = (key: string, value: unknown) =>
  value === null || typeof value === 'object' ? key : `${key} ${short(value)}`;

const short = (value: unknown) => {
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}…` : text;
};

// ── Imports and merges ──────────────────────────────────────────────────────

/** What `start_import` gives each file, or all of them. */
const ImportFields = {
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

const LeaveTags = z
  .array(z.string())
  .max(100)
  .optional()
  .describe(
    'Tags not to carry over, each with those under it: a workflow tag that asked for the RAW ' +
      '("workflows|need-raw", or "workflows")',
  );

/** A merge's answer as an agent reads it: file names, what changes, collections by path. */
function mergeBrief(result: MergeResult, paths: Map<string, string>) {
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

interface OpenUpload {
  id: string;
  filename: string;
  size: number;
  offset: number;
  replaces: string | null;
}

/** `GET /api/uploads`: an import's uploads not taken in yet, and its merges still waiting. */
interface ImportUploads {
  uploads: OpenUpload[];
  merges: { source: string; target: string; renderStatus: string }[];
}

/**
 * `finish_import` answers before clients give up on a call (claude.ai's timed out on 39
 * RAW files): it takes files in for `TAKE_IN_MS`, then waits for renders to merge until
 * `FINISH_MS`. What's left is for the next call.
 */
const TAKE_IN_MS = 25_000;
const FINISH_MS = 40_000;

// ── Tools ───────────────────────────────────────────────────────────────────

/** Links to the app at `origin` (the server's, as the client reached it). */
export function appLinks(origin: string) {
  return {
    /** The library with the filters in `query` (its query string), and the version `selected` selected. */
    library(query: string, selected?: string) {
      const params = new URLSearchParams(query);
      for (const key of ['limit', 'offset']) params.delete(key);
      if (selected) params.set('selected', selected);
      const search = params.toString();
      return `${origin}/${search ? `?${search}` : ''}`;
    },
    develop: (id: string) => `${origin}/versions/${id}/develop`,
  };
}

export function registerTools(
  server: McpServer,
  api: Api,
  scopes: readonly TokenScope[],
  agent: string,
  origin: string,
) {
  const has = (scope: TokenScope) => scopes.includes(scope);
  const links = appLinks(origin);
  /** History labels say the agent made the entry, by its token's name. */
  const labelled = (label: string) => agentLabel(label, agent);
  const read = { readOnlyHint: true, openWorldHint: false } as const;

  // read ─────────────────────────────────────────────────────────────────────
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

    server.registerTool(
      'get_mask',
      {
        title: "Read a module's mask",
        description:
          "A module instance's mask, with its shapes placed in the frame as set_mask takes them (fractions of the " +
          "frame), so it can be given back changed. The photo's frame size says what the feather's pixels are.",
        inputSchema: z.object({ id: Uuid, module: z.string().describe('A module instance id (get_photo), or a kind') }),
        annotations: read,
      },
      handle(async ({ id, module }) => {
        const recipe = await currentRecipe(api, id);
        const m = maskable(recipe, module);
        if (!m.mask) return json({ module: m.id, mask: null });
        const frame = await api.get<VersionFrame>(`/api/versions/${id}/frame`);
        const { drawn, ...rest } = m.mask;
        const shapes = drawn.flatMap((d) => {
          const shape = recipe.shapes?.[d.shape];
          return shape ? [toAgentShape(frame, d.shape, d.op, shape)] : [];
        });
        const feather = Math.round((rest.feather / Math.min(frame.width, frame.height)) * 1e4) / 1e4;
        return json({
          module: m.id,
          rangesRead: inputOf(recipe, m.id),
          mask: { ...rest, feather, shapes },
        });
      }),
    );

    server.registerTool(
      'list_tags',
      {
        title: 'List tags',
        description:
          'Every tag of the library (each level of the paths), with how many photos in the library have it or one ' +
          'under it (photos, what the app shows) and how many in the trash (trashedPhotos). Tags only trashed ' +
          'photos have are listed too (photos 0), as are tags made without photos (both 0). Renaming, merging and ' +
          'deleting tags changes trashed photos too.',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => json(await tagCounts(api))),
    );

    server.registerTool(
      'list_collections',
      {
        title: 'List collections',
        description:
          'The collections (folders photos come from), by path, with their own photos (not those under them).',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () =>
        json(
          (await collections(api))
            .sort((a, b) => a.path.localeCompare(b.path))
            .map((c) => ({ id: c.id, path: c.path, photos: c.photos })),
        ),
      ),
    );

    server.registerTool(
      'list_presets',
      {
        title: 'List presets and styles',
        description:
          "Module presets (settings for one module) and styles (several modules), the user's and the built-in ones.",
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const all = await allPresets(api);
        return json({
          presets: all
            .filter((p) => p.type === 'module')
            .map((p) => ({ id: p.id, name: p.name, module: p.moduleKind, builtIn: p.builtIn })),
          styles: all
            .filter((p) => p.type === 'style')
            .map((p) => ({
              id: p.id,
              name: p.name,
              builtIn: p.builtIn,
              modules: p.type === 'style' ? p.payload.modules.map((m) => m.kind) : [],
            })),
        });
      }),
    );

    server.registerTool(
      'list_luts',
      {
        title: 'List LUTs',
        description:
          "Creative LUTs (3D colour tables) for the lut module: the user's own and the built-in ones. Set one with " +
          'set_module, module "lut" (newInstance for another), params {lut: {id, name}}.',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const { luts } = await api.get<{ luts: UserLut[] }>('/api/luts');
        return json({
          luts: [
            ...luts.map((l) => ({ id: l.lutId, name: l.name, builtIn: false })),
            ...BUILTIN_LUTS.filter((l) => !l.retired).map((l) => ({
              id: l.id,
              name: l.name,
              description: l.description,
              builtIn: true,
            })),
          ],
        });
      }),
    );

    server.registerTool(
      'list_saved_searches',
      {
        title: 'List saved searches',
        description:
          "The user's saved searches (the library's saved filters), by name: give one as filters.savedSearch.",
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const { presets } = await api.get<{ presets: FilterPreset[] }>('/api/filter-presets');
        return json(
          presets.map((p) => {
            const params = new URLSearchParams(p.query);
            const filters = Object.fromEntries(
              [...new Set(params.keys())].map((k) => [
                k,
                params.getAll(k).length > 1 ? params.getAll(k) : params.get(k),
              ]),
            );
            return { id: p.id, name: p.name, filters };
          }),
        );
      }),
    );

    server.registerTool(
      'describe_module',
      {
        title: 'Describe a module',
        description:
          "A module kind's parameters: what each one does, its unit and range (TypeScript declarations with comments), " +
          'and the defaults of a new instance.',
        inputSchema: z.object({ kind: z.enum(MODULE_KINDS) }),
        annotations: read,
      },
      handle(async ({ kind }) => ({
        content: [
          {
            type: 'text',
            text:
              `${MODULE_TITLES[kind]} (${kind})` +
              (SINGLE_INSTANCE_KINDS.includes(kind) ? ', one instance at most' : ', may have several instances') +
              (MASKABLE_KINDS.includes(kind) ? ', maskable (set_mask)' : '') +
              `.\n\n${describeModule(kind)}\n\nDefaults: ${JSON.stringify(defaultModuleParams[kind])}`,
          },
        ],
      })),
    );
  }

  // curate ───────────────────────────────────────────────────────────────────
  if (has('curate')) {
    server.registerTool(
      'curate_photos',
      {
        title: 'Rate, flag, label, tag or correct the metadata of photos',
        description:
          'Set the rating, flag or colour label of photos, and add or remove tags, by ids or by filters (every ' +
          'photo they match, in the library: not those in the trash). It also corrects metadata that holds for a ' +
          'whole shoot (camera, lens, focal length, f-number, GPS, artist, copyright; null clears a correction): ' +
          "that is the photo's, so every version of it changes, including versions the target leaves out. " +
          'Answers how many changed, and how many already ' +
          'were as asked (unchanged). To rename, merge ' +
          'or delete a tag everywhere, trashed photos included, use rename_tag, merge_tags, delete_tag or ' +
          'bulk_update_tags instead: adding and removing tags here leaves the old one on trashed photos.',
        inputSchema: z.object({ target: Target, ...agentFields(BulkPatchFields.partial().shape) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ target, ...patch }) => {
        const { count, unchanged } = await api.post<{ count: number; unchanged: number }>('/api/versions/bulk', {
          ...(await apiTarget(api, target)),
          patch,
        });
        return json({ changed: count, unchanged });
      }),
    );

    server.registerTool(
      'curate_batch',
      {
        title: 'Rate, flag, label or tag photos, each its own way',
        description:
          `A different change for each photo in one call (up to ${MAX_CURATE} entries), in order, all or nothing: ` +
          'each entry names one version, by id or by its file name ({ file: "SWE00788.ARW" }, or the name without ' +
          'its extension; with captured, a day or an ISO time, when the name repeats across years), and sets its ' +
          'rating, flag or colour label, or adds and removes tags. Check with dryRun first (nothing is kept): it ' +
          'answers each entry that would change something, before and after, and how many were already as asked. ' +
          'An entry that can’t be done (no such version, a name meaning several: their ids are listed) stops the ' +
          'whole batch. For the same change on many photos, curate_photos is simpler.',
        inputSchema: z.object({
          entries: z
            .array(z.object({ target: CurateEntrySchema.shape.target, ...agentFields(CurationFields.partial().shape) }))
            .min(1)
            .max(MAX_CURATE),
          dryRun: DryRun,
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ entries, dryRun }) => {
        const result = await api.post<CurateBatchResult>('/api/versions/batch', { entries, dryRun: !!dryRun });
        const problems = result.entries.filter((e) => e.problem);
        if (problems.length && !dryRun)
          return refused(
            `Nothing was changed: ${problems
              .map(
                (p) =>
                  `entry ${p.index}: ${p.problem}` +
                  (p.candidates?.length
                    ? ` (${p.candidates.map((c) => `${c.id} ${c.filename} ${c.capturedAt ?? 'not read yet'}${c.versionName ? ` “${c.versionName}”` : ''}`).join('; ')})`
                    : ''),
              )
              .join('; ')}`,
          );
        const ids = [...new Set(result.entries.flatMap((e) => (e.id ? [e.id] : [])))];
        return json({
          ...(dryRun && {
            dryRun: problems.length
              ? 'nothing was changed; the entries with a problem would stop it'
              : 'nothing was changed',
          }),
          changed: result.changed,
          unchanged: result.unchanged,
          entries: result.entries,
          ...(!dryRun &&
            ids.length > 0 &&
            ids.length <= MAX_FILTER_IDS && { link: links.library(ids.map((id) => `id=${id}`).join('&')) }),
        });
      }),
    );

    server.registerTool(
      'set_photo_details',
      {
        title: "Set a photo's details",
        description:
          'Set the details of one version, as its info panel does: title, description, version name, rating, flag, ' +
          'colour label, all its tags, and corrections of the metadata (capture time, camera, lens, exposure, GPS, ' +
          "artist, copyright: the photo's, every version's). Only the fields given change; null clears one.",
        inputSchema: z.object({ id: Uuid, ...agentFields(VersionPatch.partial().shape) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ id, ...patch }) => json(brief(await api.patch<PhotoDetail>(`/api/versions/${id}`, patch)))),
    );

    server.registerTool(
      'move_to_collection',
      {
        title: 'Move photos to a collection',
        description:
          'Put photos in a collection, by path ("2024|Japan": levels made if missing), or null for none. A photo ' +
          'moves with all its versions. Answers how many photos moved.',
        inputSchema: z.object({ target: Target, collection: z.string().min(1).nullable() }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ target, collection }) => {
        const collectionId = collection === null ? null : await collectionAt(api, collection);
        return json({
          moved: (
            await api.post<{ count: number }>('/api/versions/collection', {
              ...(await apiTarget(api, target)),
              collectionId,
            })
          ).count,
        });
      }),
    );

    server.registerTool(
      'rename_tag',
      {
        title: 'Rename or move a tag',
        description:
          'Rename a tag, or move it by giving another path ("Alice" → "People|Alice"), with the tags under it, on ' +
          'every photo, those in the trash too (so a restore brings back none of the old name). Answers how many ' +
          'changed in the library (photos) and in the trash (trashedPhotos); dryRun answers it changing nothing. ' +
          (has('delete')
            ? 'Merging into a tag that exists is merge_tags; many changes at once are bulk_update_tags.'
            : "Renaming onto a tag that exists would merge them, which this connection can't: merging needs the " +
              'delete scope, which the user grants when connecting. Many renames at once are bulk_update_tags.'),
        inputSchema: z.object({ from: z.string(), to: z.string(), dryRun: DryRun }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ from, to, dryRun }) => tagOperation(api, { op: 'rename', from, to }, dryRun)),
    );

    server.registerTool(
      'bulk_update_tags',
      {
        title: 'Rename, merge or delete tags in bulk',
        description:
          'Many tag changes at once (up to 500), in the order given, all or nothing: rename (or move: another path), ' +
          (has('delete') ? 'merge (into a tag, existing or not) and delete, ' : '') +
          'each with the tags under it, on every photo, those in the trash too. Order matters: move a tag out ' +
          '("People|Alice|Kids" → "People|Kids") before renaming or deleting its parent. Check with dryRun first ' +
          '(nothing is kept): each operation answers how many photos it changes in the library (photos) and in the ' +
          'trash (trashedPhotos), after those before it, or the conflict that stops the batch (a tag that does not ' +
          'exist, a rename onto one that does). Read the tags with list_tags.' +
          (has('delete')
            ? ''
            : " Merging and deleting need the delete scope, which this connection doesn't have (the user grants it " +
              'when connecting).'),
        inputSchema: z.object({
          operations: z
            .array(
              z.object({
                op: z.enum(has('delete') ? ['rename', 'merge', 'delete'] : ['rename']),
                from: z.string().describe('The tag, as a path ("People|Alice")'),
                to: z.string().optional().describe('Its new path (rename), or the tag it merges into (merge)'),
              }),
            )
            .min(1)
            .max(500),
          dryRun: DryRun,
        }),
        annotations: { destructiveHint: has('delete'), openWorldHint: false },
      },
      handle(async ({ operations, dryRun }) => {
        const ops: TagOperation[] = [];
        for (const [i, { op, from, to }] of operations.entries()) {
          if (op !== 'delete' && to === undefined) return refused(`Operation ${i + 1} (${op}) needs “to”`);
          if (op !== 'rename' && !has('delete'))
            return refused(`Operation ${i + 1}: ${op} needs the delete scope, which this connection doesn't have`);
          ops.push(op === 'delete' ? { op, from } : { op, from, to: to! });
        }
        return tagBatch(api, ops, dryRun);
      }),
    );

    server.registerTool(
      'save_search',
      {
        title: 'Save a search',
        description:
          "Save filters under a name, as the library's saved filters: the user finds it in the sidebar. A search " +
          'with that name is replaced only with replace.',
        inputSchema: z.object({
          name: z.string().trim().min(1).max(200),
          filters: Filters,
          replace: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ name, filters, replace }) => {
        const { presets } = await api.get<{ presets: FilterPreset[] }>('/api/filter-presets');
        const same = presets.find((p) => p.name === name);
        if (same && !replace) throw new ApiError(409, `There is a saved search “${name}”: replace it?`);
        const saved = await api.post<FilterPreset>('/api/filter-presets', {
          name,
          query: await filterQuery(api, filters),
        });
        return json({ id: saved.id, name: saved.name, replaced: !!same });
      }),
    );

    server.registerTool(
      'rename_saved_search',
      {
        title: 'Rename a saved search',
        description: "Rename one of the user's saved searches.",
        inputSchema: z.object({
          search: z.string().describe('Its name or id'),
          name: z.string().trim().min(1).max(200),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ search, name }) => {
        const found = await savedSearch(api, search);
        await api.patch(`/api/filter-presets/${found.id}`, { name });
        return json({ id: found.id, was: found.name, name });
      }),
    );

    server.registerTool(
      'move_version',
      {
        title: 'Reorder a version',
        description:
          "Move a version among its photo's versions (get_photo lists them in order): to position 1 for the first.",
        inputSchema: z.object({ id: Uuid, position: z.number().int().min(1) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ id, position }) => {
        await api.post(`/api/versions/${id}/move`, { position: position - 1 });
        const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
        return json({ versions: d.versions.map((v) => ({ id: v.id, name: v.name, index: v.index })) });
      }),
    );

    server.registerTool(
      'rename_collections',
      {
        title: 'Rename collections in bulk',
        description:
          'Rename or move many collections at once (up to 500), all or nothing: work out the new names from ' +
          'list_collections, check them with dryRun (nothing is kept), then apply. Collections may swap names; a ' +
          'name taken among its new siblings stops the whole batch and says where. Answers each path before and after.',
        inputSchema: z.object({
          renames: z
            .array(
              z.object({
                collection: z.string().describe('Its path ("2024|Japan") or id'),
                name: z.string().min(1).optional().describe('Its new name ("|" is not allowed)'),
                parent: z
                  .string()
                  .nullable()
                  .optional()
                  .describe('An existing collection to move it under, by path or id; null: the top'),
              }),
            )
            .min(1)
            .max(500),
          dryRun: z.boolean().optional().describe('Check it and answer what it would make, changing nothing'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ renames, dryRun }) => {
        const all = await collections(api);
        const idOf = (ref: string) => {
          const found = all.find((c) => c.id === ref || c.path.toLowerCase() === ref.toLowerCase());
          if (!found) throw new ApiError(404, `No collection “${ref}” (list_collections lists them)`);
          return found.id;
        };
        const body = renames.map((r) => ({
          id: idOf(r.collection),
          ...(r.name !== undefined && { name: r.name }),
          ...(r.parent !== undefined && { parentId: r.parent === null ? null : idOf(r.parent) }),
        }));
        const result = await api.post<{ renamed: { was: string; path: string }[]; dryRun: boolean }>(
          '/api/collections/rename',
          { renames: body, dryRun: !!dryRun },
        );
        return json({
          ...(result.dryRun && { dryRun: 'nothing was changed' }),
          renamed: result.renamed.map((r) => ({ was: r.was, now: r.path })),
        });
      }),
    );

    server.registerTool(
      'create_tag',
      {
        title: 'Create a tag',
        description:
          'Add a tag no photo has yet (a path: "People|Alice"), so that it is offered in the app; tagging a photo ' +
          '(curate_photos) makes tags too.',
        inputSchema: z.object({ tag: z.string() }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ tag }) => json(await api.post('/api/tags', { tag }))),
    );

    server.registerTool(
      'create_collection',
      {
        title: 'Create a collection',
        description: 'Make a collection by path ("2024|Japan"), its missing levels with it. Answers its id.',
        inputSchema: z.object({ path: z.string().min(1) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ path }) => json({ id: await collectionAt(api, path), path })),
    );

    server.registerTool(
      'move_collection',
      {
        title: 'Rename or move a collection',
        description:
          'Rename a collection, or move it (with the collections and photos under it) under another one, or to the ' +
          'top with parent null. Names are unique among siblings: to combine two, merge_collections (delete scope). ' +
          'Many at once: rename_collections.',
        inputSchema: z.object({
          collection: z.string().describe('Its path ("2024|Japan") or id'),
          name: z.string().min(1).optional().describe('Its new name ("|" is not allowed in names)'),
          parent: z
            .string()
            .nullable()
            .optional()
            .describe('The collection to move it under, by path (made if missing) or id; null: the top'),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ collection, name, parent }) => {
        if (name === undefined && parent === undefined) throw new ApiError(400, 'Give a new name, a parent, or both');
        const { found } = await findCollection(api, collection);
        const parentId = parent === undefined ? undefined : parent === null ? null : await collectionAt(api, parent);
        await api.patch(`/api/collections/${found.id}`, {
          ...(name !== undefined && { name }),
          ...(parentId !== undefined && { parentId }),
        });
        const path = (await collections(api)).find((c) => c.id === found.id)?.path;
        return json({ id: found.id, was: found.path, path });
      }),
    );

    server.registerTool(
      'start_import',
      {
        title: 'Import files: start',
        description:
          "Import RAW files or images from where you are (the user's computer) into the library: the files don't " +
          "go through tool calls. Give each file's name, size and SHA-256 (sha256sum or shasum -a 256): those the " +
          'library has already (or its trash, or deleted before) are answered as skipped, sending nothing. Each other ' +
          'file gets an upload address of its own, valid some hours and only for it: send the whole file there with ' +
          'a PUT (curl -sS --fail-with-body -T <file> <url>; send it again if it fails), then call finish_import. ' +
          "Collection, tags, rating, label and flag are given for all files, or per file (the file's win). Sidecars " +
          "(.xmp) aren't read: give what they say as tags, rating and label. Files the server won't start yet (too " +
          'many uploads in progress) are answered as notStarted, after those that got an address.' +
          (has('delete')
            ? ' A file given replaces (a version in the library: its JPEG) is its RAW: finish_import merges the ' +
              'JPEG into it, as merge_photos does.'
            : ''),
        inputSchema: z.object({
          files: z
            .array(
              z.object({
                name: z.string().min(1).max(500).describe('Its file name (SWE02605.ARW)'),
                size: z.number().int().min(1).describe('In bytes'),
                sha256: z
                  .string()
                  .regex(/^[0-9a-fA-F]{64}$/)
                  .describe('Its SHA-256, in hex'),
                modified: z.string().optional().describe('When it was last modified (ISO 8601)'),
                ...ImportFields,
                ...(has('delete') && {
                  replaces: Uuid.optional().describe(
                    'The version (a JPEG of the same capture) this RAW file replaces: merged into it once in',
                  ),
                }),
              }),
            )
            .min(1)
            .max(200),
          ...ImportFields,
          allowDeleted: z
            .boolean()
            .optional()
            .describe('Import files deleted before, or only in the trash (they come back as new versions)'),
          import: Uuid.optional().describe(
            "An import started before (start_import's answer): its files are added to it",
          ),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ files, allowDeleted, import: given, ...all }) => {
        const hashes = [...new Set(files.map((f) => f.sha256.toLowerCase()))];
        const { files: known } = await api.post<{
          files: { sha256: string; status: 'library' | 'trash' | 'deleted'; filename?: string; versionId?: string }[];
        }>('/api/photos/check', { hashes });
        const knownBy = new Map(known.map((k) => [k.sha256, k]));
        const importId = given ?? randomUUID();
        const send: { name: string; url: string; size: number }[] = [];
        const skipped: { name: string; reason: string; versionId?: string }[] = [];
        const seen = new Set<string>();
        let expiresAt: string | undefined;
        // Files not started because the server refused one (too many uploads in progress, a
        // rate limit): those started before keep their addresses, answered with the rest.
        const refused: { names: string[]; reason: string }[] = [];
        for (const [index, file] of files.entries()) {
          const sha256 = file.sha256.toLowerCase();
          const k = knownBy.get(sha256);
          if (seen.has(sha256)) {
            skipped.push({ name: file.name, reason: 'The same file as another one given' });
            continue;
          }
          seen.add(sha256);
          if (k?.status === 'library') {
            skipped.push({
              name: file.name,
              reason: `Already in the library as ${k.filename}`,
              ...(k.versionId && { versionId: k.versionId }),
            });
            continue;
          }
          if (k && !allowDeleted) {
            skipped.push({
              name: file.name,
              reason:
                k.status === 'trash'
                  ? 'In the trash (restore_photos brings it back; allowDeleted imports it again as a new version)'
                  : 'Deleted for good before (allowDeleted imports it again)',
            });
            continue;
          }
          // The file's own fields win over those given for all.
          const fields = {
            ...all,
            ...Object.fromEntries(Object.entries(file).filter(([, v]) => v !== undefined)),
          } as typeof file;
          const replaces = (file as { replaces?: string }).replaces;
          const modified = fields.modified ? Date.parse(fields.modified) : NaN;
          const started = await api
            .post<{
              id?: string;
              link?: string;
              linkExpiresAt?: string;
              skipped?: { reason: string };
            }>('/api/uploads', {
              name: file.name,
              size: file.size,
              ...(Number.isFinite(modified) && { modified }),
              import: importId,
              allowDeleted: !!allowDeleted,
              link: true,
              ...(fields.collection && { collection: fields.collection.split('|').map((n) => n.trim()) }),
              ...(fields.tags && { tags: fields.tags }),
              ...(fields.rating !== undefined && { rating: fields.rating }),
              ...(fields.label && { label: fields.label }),
              ...(fields.flag && { flag: fields.flag }),
              ...(replaces && { replaces }),
            })
            .catch((err: unknown) => {
              // Refused before any was started: the call failed as a whole, nothing to keep.
              if (!(err instanceof ApiError) || !send.length) throw err;
              refused.push({ names: files.slice(index).map((f) => f.name), reason: err.message });
              return null;
            });
          if (!started) break;
          if (started.skipped) {
            skipped.push({ name: file.name, reason: started.skipped.reason });
            continue;
          }
          send.push({ name: file.name, url: `${origin}/api/upload-links/${started.link}`, size: file.size });
          expiresAt = started.linkExpiresAt;
        }
        return json({
          import: importId,
          ...(send.length && {
            send,
            expiresAt,
            next:
              'PUT each file to its url (curl -sS --fail-with-body -T <file> <url>; a GET of the url says how much ' +
              `arrived), then finish_import with import ${importId}`,
          }),
          ...(skipped.length && { skipped }),
          ...(refused[0] && {
            notStarted: refused[0].names,
            notStartedNote:
              `Refused (${refused[0].reason}): send the files above, call finish_import, ` +
              `then give these to start_import again with import ${importId}`,
          }),
          link: links.library(queryString({ import: importId })),
        });
      }),
    );

    server.registerTool(
      'finish_import',
      {
        title: 'Import files: finish',
        description:
          'Take in the files of an import (start_import) that were sent whole: each becomes a photo in the library, ' +
          'rendered in the background. Answers the new versions, the files skipped and why, and those not all sent ' +
          '(send them again, then call this again; abandon drops them). It takes in what it can in under a minute: ' +
          'if some are left (waiting), call it again, as many times as it says.' +
          (has('delete')
            ? ' Files that replace a JPEG are merged into it once their capture time is read (their first render), ' +
              'by this call or a later one: those not read yet are answered as toMerge. Call it again a few ' +
              'minutes later to merge them (or merge_photos with the pairs).'
            : ''),
        inputSchema: z.object({
          import: Uuid,
          abandon: z.boolean().optional().describe('Drop the files not all sent, rather than wait for them'),
          ...(has('delete') && { leaveTags: LeaveTags }),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async (args) => {
        const { import: importId, abandon } = args;
        const leaveTags = 'leaveTags' in args ? (args.leaveTags as string[] | undefined) : undefined;
        const started = Date.now();
        const listUploads = () => api.get<ImportUploads>(`/api/uploads?${queryString({ import: importId })}`);
        const { uploads } = await listUploads();
        const created: { name: string; id: string }[] = [];
        const skipped: { name: string; reason: string }[] = [];
        const notSent: { name: string; received: number; size: number }[] = [];
        const failed: { name: string; error: string }[] = [];
        let waiting = 0;
        for (const u of uploads) {
          // Clients give up on a call after a while: the rest is for the next one.
          if (Date.now() - started > TAKE_IN_MS) {
            waiting++;
            continue;
          }
          if (u.offset !== u.size) {
            if (abandon) await api.delete(`/api/uploads/${u.id}`);
            else notSent.push({ name: u.filename, received: u.offset, size: u.size });
            continue;
          }
          try {
            const done = await api.post<{ created: Photo[]; skipped: { reason: string }[] }>(
              `/api/uploads/${u.id}/complete`,
            );
            for (const s of done.skipped) skipped.push({ name: u.filename, reason: s.reason });
            const first = done.created[0];
            if (first) created.push({ name: u.filename, id: first.id });
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            failed.push({ name: u.filename, error: err.message });
          }
        }
        // The import's RAWs waiting to replace their JPEGs, whichever call took them in: merged
        // once their capture time is read (their first render), as long as that takes here.
        let merged: ReturnType<typeof mergeBrief> | undefined;
        const pair = ({ source, target }: { source: string; target: string }) => ({ source, target });
        let toMerge = (await listUploads()).merges.map(pair);
        if (toMerge.length && has('delete')) {
          let ready: typeof toMerge = [];
          for (;;) {
            const { merges } = await listUploads();
            toMerge = merges.map(pair);
            ready = merges.filter((m) => m.renderStatus !== 'pending').map(pair);
            if (ready.length === toMerge.length || Date.now() - started > FINISH_MS) break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          const mergePairs = (pairs: typeof ready) =>
            api.post<MergeResult>('/api/versions/merge', { pairs, leaveTags } satisfies MergeRequest);
          if (ready.length) {
            let result = await mergePairs(ready);
            // A refused pair stops a merge: the others go without it, and it's answered.
            const { refused } = result;
            const rest = ready.filter((p) => !refused.some((r) => r.source.id === p.source));
            if (!result.applied && refused.length && rest.length) {
              result = { ...(await mergePairs(rest)), refused };
              ready = rest;
            }
            merged = mergeBrief(result, await collectionPaths(api));
            if (result.applied) toMerge = toMerge.filter((p) => !ready.some((r) => r.target === p.target));
          }
        }
        const { total } = await api.get<{ total: number }>(
          `/api/versions?${queryString({ import: importId, limit: 1 })}`,
        );
        return json({
          import: importId,
          created,
          ...(skipped.length && { skipped }),
          ...(notSent.length && {
            notSent,
            note: 'Not all of these arrived: PUT them again to their addresses, then call finish_import again',
          }),
          ...(failed.length && { failed }),
          ...(waiting && {
            waiting,
            waitingNote: 'Not taken in yet (this call ran out of time): call finish_import again',
          }),
          ...(merged && { merged }),
          ...(toMerge.length && {
            toMerge,
            toMergeNote:
              'Not merged yet (still rendering, or refused above): call finish_import again in a few minutes, ' +
              'or merge_photos with these pairs',
          }),
          versionsInImport: total,
          link: links.library(queryString({ import: importId })),
        });
      }),
    );
  }

  // edit ─────────────────────────────────────────────────────────────────────
  if (has('edit')) {
    const MAX_EDITED = 200;
    const editResult = (outcome: Awaited<ReturnType<typeof editRecipes>>) => ({
      edited: outcome.edited.length,
      ...(outcome.unchanged.length && { unchanged: outcome.unchanged.length }),
      ...(outcome.notReady.length && { notReadyYet: outcome.notReady }),
      ...(outcome.failed.length && { failed: outcome.failed, why: 'edited elsewhere meanwhile, or gone' }),
    });

    server.registerTool(
      'apply_preset',
      {
        title: 'Apply a module preset',
        description:
          'Apply a module preset (list_presets) to photos, as a new history entry on each: to the first instance ' +
          `of its module, or with newInstance onto a new one. At most ${MAX_EDITED} photos at once. With one ` +
          'photo, answers it rendered.',
        inputSchema: z.object({
          target: Target,
          preset: z.string().describe('Its id or name'),
          module: z.enum(MODULE_KINDS).optional().describe('Its module, when several presets have that name'),
          newInstance: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ target, preset: ref, module, newInstance }) => {
        const preset = findPreset(await allPresets(api), ref, 'module', module);
        if (preset.type !== 'module') throw new ApiError(400, 'That’s a style: apply_style');
        const ids = await targetIds(api, target, MAX_EDITED);
        const asNew = !!newInstance && canAppendPreset(preset.moduleKind);
        const label = labelled(
          `${MODULE_TITLES[preset.moduleKind]}: preset ${preset.name}${asNew ? ' (new instance)' : ''}`,
        );
        const outcome = await editRecipes(api, ids, label, (r) =>
          applyPresetToRecipe(r, preset.moduleKind, preset.payload, asNew),
        );
        return afterEdit(api, ids, editResult(outcome));
      }),
    );

    server.registerTool(
      'apply_style',
      {
        title: 'Apply a style',
        description:
          'Apply a style (list_presets: several modules) to photos, as a new history entry on each; with append, ' +
          `its instances go after the photo's own rather than replacing them. At most ${MAX_EDITED} photos at once.`,
        inputSchema: z.object({
          target: Target,
          style: z.string().describe('Its id or name'),
          append: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ target, style: ref, append }) => {
        const style = findPreset(await allPresets(api), ref, 'style');
        if (style.type !== 'style') throw new ApiError(400, 'That’s a module preset: apply_preset');
        const ids = await targetIds(api, target, MAX_EDITED);
        const label = labelled(`Style: ${style.name}${append ? ' (appended)' : ''}`);
        const outcome = await editRecipes(api, ids, label, (r) => applyStyle(r, style.payload, !!append));
        return afterEdit(api, ids, editResult(outcome));
      }),
    );

    server.registerTool(
      'set_module',
      {
        title: 'Set a module',
        description:
          'Change one module instance of a photo (get_photo lists them): its parameters (only those given change; ' +
          'describe_module says what they are), switch it on or off, or add a new instance. A new history entry; ' +
          'answers the photo rendered. Unknown parameters and invalid values are refused, with why.',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          module: z
            .string()
            .describe('An instance id from get_photo, or a module kind (its first instance, added if missing)'),
          newInstance: z.boolean().optional().describe('Add a new instance of the kind after the others, and set it'),
          enabled: z.boolean().optional(),
          params: z.record(z.string(), z.unknown()).optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, module, newInstance, enabled, params }) => {
        let label = '';
        let setId = '';
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const { kind, instanceId, recipe: next0 } = resolveInstance(recipe, module, newInstance);
            setId = instanceId;
            let next = next0;
            const known = Object.keys(defaultModuleParams[kind]);
            const unknown = Object.keys(params ?? {}).filter((k) => !known.includes(k));
            if (unknown.length)
              throw new ApiError(
                400,
                `${MODULE_TITLES[kind]} has no parameter ${unknown.join(', ')}; its parameters: ${known.join(', ')}`,
              );
            next = updateInstance(next, kind, instanceId, {
              ...(enabled !== undefined && { enabled }),
              ...(params && { params: params as never }),
              // Parameters set by hand: switched on, as in the developer.
              ...(params && enabled === undefined && { enabled: true }),
            });
            const normalized = normalizeEditParams(next);
            const set = normalized.modules.find((m) => m.id === instanceId);
            const problems: string[] = [];
            for (const [key, value] of Object.entries(params ?? {})) {
              const kept = (set?.params as Record<string, unknown> | undefined)?.[key];
              const d = difference(value, kept, key);
              if (d)
                problems.push(
                  `${d.path}: ${short(d.sent)} isn't valid (describe_module ${kind}); it would be ${short(d.kept)}`,
                );
            }
            if (problems.length) throw new ApiError(400, problems.join('\n'));
            const what = Object.entries(params ?? {}).map(([k, v]) => changed(k, v));
            if (enabled !== undefined) what.unshift(enabled ? 'on' : 'off');
            label = labelled(
              `${MODULE_TITLES[kind]}${newInstance ? ' (new instance)' : ''}: ${what.join(', ') || 'added'}`,
            );
            return normalized;
          },
        );
        return afterEdit(api, [id], { ...editResult(outcome), module: setId });
      }),
    );

    server.registerTool(
      'set_mask',
      {
        title: "Set a module's mask",
        description:
          'Make a module instance apply only somewhere: its mask is the shapes (combined in order) times the ranges ' +
          "measured on the module's input, feathered, inverted if asked, times opacity. Only the fields given change; " +
          'shapes, if given, replace the shapes (keep one with {type: "existing"}); clear removes the mask. For a ' +
          "local edit, mask a new instance (newInstance) rather than the photo's own. A new history entry; answers " +
          'the photo rendered and the mask (yellow where it applies).',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          module: z.string().describe('An instance id from get_photo, or a module kind (its first instance)'),
          newInstance: z.boolean().optional().describe('Add a new instance of the kind after the others, and mask it'),
          params: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("The instance's parameters to set too (as set_module)"),
          clear: z.boolean().optional().describe('Remove the mask: the instance applies everywhere'),
          shapes: z.array(ShapeInput).max(20).optional(),
          luminance: Range.optional().describe('EV from middle grey'),
          saturation: Range.optional().describe('0 grey, skin ≈ 0.5–0.7, blue sky ≈ 1'),
          hue: HueRange.optional(),
          red: Range.optional().describe('EV from middle grey'),
          green: Range.optional(),
          blue: Range.optional(),
          feather: z
            .number()
            .min(0)
            .max(0.25)
            .optional()
            .describe("Softens the whole mask's edges, in fractions of the frame's shorter side (0.02: a soft edge)"),
          edgeAware: z.boolean().optional().describe("The feathering follows the image's edges (snaps to the subject)"),
          invert: z.boolean().optional(),
          opacity: z.number().min(0).max(1).optional(),
          blend: z.enum(BLEND_MODES).optional(),
          source: z
            .boolean()
            .optional()
            .describe(
              'Glow and diffuse only: the mask selects what the module spreads from, not where it lands (light ' +
                'from the masked part glows past its edge; diffuse spreads the masked part over the rest). The ' +
                'blend mode is then unused',
            ),
          enabled: z.boolean().optional().describe('The mask on or off (off: the instance applies everywhere)'),
          images: z
            .enum(['both', 'render', 'mask', 'none'])
            .optional()
            .describe('What to answer with: the render and the mask (the default), one, or none'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, module, newInstance, params, clear, shapes, images, ...fields }) => {
        const placed = shapes?.some((sh) => sh.type !== 'existing' && sh.type !== 'mask');
        const frame =
          placed || fields.feather !== undefined ? await api.get<VersionFrame>(`/api/versions/${id}/frame`) : null;
        // The recipe's feather is in full-resolution pixels; agents give a fraction of the frame.
        if (fields.feather !== undefined)
          fields.feather = Math.round(fields.feather * Math.min(frame!.width, frame!.height));
        let measuredOn = '';
        let label = '';
        let masked = '';
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const resolved = resolveInstance(recipe, module, newInstance);
            const { kind, instanceId } = resolved;
            if (!MASKABLE_KINDS.includes(kind)) throw new ApiError(400, `${MODULE_TITLES[kind]} can't be masked`);
            if (fields.source && !SOURCE_MASK_KINDS.includes(kind))
              throw new ApiError(400, `Only glow and diffuse can mask their source, not ${MODULE_TITLES[kind]}`);
            masked = instanceId;
            measuredOn = inputOf(resolved.recipe, instanceId);
            let next = resolved.recipe;
            const what: string[] = [];
            if (params) {
              const known = Object.keys(defaultModuleParams[kind]);
              const unknown = Object.keys(params).filter((k) => !known.includes(k));
              if (unknown.length)
                throw new ApiError(400, `${MODULE_TITLES[kind]} has no parameter ${unknown.join(', ')}`);
              next = updateInstance(next, kind, instanceId, { enabled: true, params: params as never });
              what.push(...Object.entries(params).map(([k, v]) => changed(k, v)));
            }
            if (clear) {
              next = removeMask(next, instanceId);
              what.push('mask removed');
            } else {
              const patch: Partial<Mask> = {};
              for (const [key, value] of Object.entries(fields)) {
                if (value === undefined) continue;
                (patch as Record<string, unknown>)[key] = value;
                what.push(changed(key, value));
              }
              if (shapes) {
                const current = next.modules.find((m) => m.id === instanceId)?.mask;
                const all = { ...next.shapes };
                const drawn: DrawnShape[] = [];
                for (const sh of shapes) {
                  if (sh.type === 'existing') {
                    const was = current?.drawn.find((d) => d.shape === sh.shape);
                    if (!was) throw new ApiError(404, `No shape “${sh.shape}” in this mask (get_mask lists them)`);
                    drawn.push({ shape: sh.shape, op: sh.op ?? was.op });
                    continue;
                  }
                  if (sh.type === 'mask' && kind === 'multipleExposure')
                    throw new ApiError(400, "Multiple exposure's mask is made on the sensor: it can't reuse a mask");
                  if (sh.type === 'mask' && !rasterSources(next, instanceId).some((m) => m.id === sh.module))
                    throw new ApiError(
                      400,
                      `“${sh.module}” doesn't run before ${instanceId} (modules run in a fixed order by kind: ` +
                        `get_photo's runs), or can't be masked: a mask can only reuse the mask of one that runs earlier`,
                    );
                  const shapeId = freshShapeId(Object.keys(all));
                  all[shapeId] = toRecipeShape(frame!, sh as Exclude<AgentShape, { type: 'existing' }>);
                  drawn.push({ shape: shapeId, op: sh.op ?? 'union' });
                }
                next = { ...next, shapes: sortedShapes(all) };
                patch.drawn = drawn;
                what.push(`${shapes.length} shape${shapes.length === 1 ? '' : 's'}`);
              }
              next = updateMask(next, kind, instanceId, patch);
            }
            const normalized = normalizeEditParams(next);
            const set = normalized.modules.find((m) => m.id === instanceId);
            const problems: string[] = [];
            for (const [key, value] of Object.entries(params ?? {})) {
              const kept = (set?.params as Record<string, unknown> | undefined)?.[key];
              const d = difference(value, kept, key);
              if (d)
                problems.push(
                  `${d.path}: ${short(d.sent)} isn't valid (describe_module ${kind}); it would be ${short(d.kept)}`,
                );
            }
            if (!clear && !set?.mask) problems.push(`${MODULE_TITLES[kind]} can't be masked here`);
            if (problems.length) throw new ApiError(400, problems.join('\n'));
            label = labelled(
              `${MODULE_TITLES[kind]}${newInstance ? ' (new instance)' : ''}: ${what.join(', ') || 'mask'}`,
            );
            return normalized;
          },
        );
        const answer = images ?? 'both';
        const outcomeOf = { ...editResult(outcome), module: masked, rangesRead: measuredOn };
        const result =
          answer === 'both' || answer === 'render' ? await afterEdit(api, [id], outcomeOf) : json(outcomeOf);
        if (clear || !outcome.edited.length || answer === 'render' || answer === 'none') return result;
        const overlay = await inspectView(api, id, {
          size: 640,
          overlay: { instance: masked, part: 'mask', values: false },
        })
          .then((img) => [{ type: 'text' as const, text: 'The mask (yellow where it applies):' }, img])
          .catch(() => []);
        return { ...result, content: [...result.content, ...overlay] };
      }),
    );

    server.registerTool(
      'copy_edits',
      {
        title: 'Copy edits to other photos',
        description:
          "Copy a photo's edits onto others, as the developer's copy and paste does: its module instances (by " +
          'default the enabled ones but crop, retouch and lens, which belong to their image), with their masks. ' +
          "Each replaces the target's instance of its kind (its first one with the first…), or with append is " +
          `added after them. A new history entry on each; at most ${MAX_EDITED} photos.`,
        inputSchema: z.object({
          from: Uuid.describe('The photo (version) to copy from'),
          target: Target,
          modules: z
            .array(z.string())
            .optional()
            .describe('Instance ids (get_photo) or kinds (all their instances) to copy; default as described'),
          append: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ from, target, modules, append }) => {
        const [source, recipe] = await Promise.all([entry(api, from), currentRecipe(api, from)]);
        const picked = pickInstances(recipe, modules);
        if (!picked.length) throw new ApiError(400, 'Nothing to copy: no enabled module but crop, retouch and lens');
        const style = styleFromRecipe(
          recipe,
          picked.map((m) => m.id),
        );
        const ids = (await targetIds(api, target, MAX_EDITED)).filter((id) => id !== from);
        const label = labelled(`Paste from ${source.filename.replace(/\.[^.]+$/, '')}${append ? ' (appended)' : ''}`);
        const outcome = await editRecipes(api, ids, label, (r) => applyStyle(r, style, !!append));
        return afterEdit(api, ids, {
          ...editResult(outcome),
          copied: picked.map((m) => m.id),
        });
      }),
    );

    server.registerTool(
      'auto_tune',
      {
        title: 'Auto-tune',
        description:
          "Run a module's auto-tune, as the developer's wand does: filmic's white and black exposures (and " +
          'dynamic range) measured from the photo, or the tone curve fitted to it. A new history entry on each ' +
          `photo; at most ${MAX_EDITED}. With one photo, answers the values it found, rendered.`,
        inputSchema: z.object({
          target: Target,
          modules: z
            .array(z.enum(AUTO_TUNE_KINDS as unknown as ['filmic', 'toneCurve']))
            .min(1)
            .optional()
            .describe('filmic (the default), toneCurve, or both'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ target, modules }) => {
        const kinds = modules ?? ['filmic'];
        const ids = await targetIds(api, target, MAX_EDITED);
        const label = labelled(`Auto-tune: ${kinds.map((k) => MODULE_TITLES[k]).join(', ')}`);
        const outcome = await editRecipes(api, ids, label, (recipe) => {
          let next = recipe;
          for (const kind of kinds) {
            const id = next.modules.find((m) => m.kind === kind)?.id ?? kind;
            next = updateInstance(next, kind, id, { enabled: true });
            // Resolved by the render worker, which writes the entry back (`autoTune.ts`).
            next = { ...next, modules: next.modules.map((m) => (m.id === id ? { ...m, autoTune: true as const } : m)) };
          }
          return next;
        });
        const result = await afterEdit(api, ids, editResult(outcome));
        if (ids.length !== 1 || !outcome.edited.length) return result;
        const tuned = (await currentRecipe(api, ids[0]!)).modules.filter((m) => (kinds as string[]).includes(m.kind));
        const found = {
          type: 'text' as const,
          text: JSON.stringify({
            tuned: tuned.map((m) => ({ id: m.id, ...(m.autoTune && { pending: true }), params: m.params })),
          }),
        };
        return { ...result, content: [found, ...result.content] };
      }),
    );

    /** A preset or style of the user's by id or name: built-in ones can't change. */
    const ownPreset = async (ref: string, type?: Preset['type']) => {
      const all = (await api.get<{ presets: Preset[] }>('/api/presets')).presets;
      const named = all.filter(
        (p) => (p.id === ref || p.name.toLowerCase() === ref.toLowerCase()) && (!type || p.type === type),
      );
      if (!named.length) {
        const builtIn = [...BUILTIN_PRESETS, ...BUILTIN_STYLES].some((p) => p.id === ref || p.name === ref);
        throw new ApiError(
          404,
          builtIn ? `“${ref}” is built in: it can't change` : `No preset or style “${ref}” of yours`,
        );
      }
      if (named.length > 1)
        throw new ApiError(400, `Several are called “${ref}”: give the id (${named.map((p) => p.id).join(', ')})`);
      return { preset: named[0]!, all };
    };

    server.registerTool(
      'save_preset',
      {
        title: 'Save a module preset',
        description:
          "Save one module instance of a photo as a preset of the user's (list_presets; apply_preset applies it), " +
          'as the developer does: all its parameters, or some groups of them; with its mask if asked; marked to ' +
          'auto-tune if asked (filmic, tone curve). A preset of that module with that name is replaced only with replace.',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          module: z.string().describe('An instance id (get_photo), or a kind: its first instance'),
          name: z.string().trim().min(1).max(200),
          groups: z
            .array(z.string())
            .optional()
            .describe('Only these groups of parameters, for modules that have them (the error lists them)'),
          includeMask: z.boolean().optional(),
          autoTune: z.boolean().optional(),
          replace: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, module, name, groups, includeMask, autoTune, replace }) => {
        const recipe = await currentRecipe(api, id);
        const m = recipe.modules.find((x) => x.id === module) ?? recipe.modules.find((x) => x.kind === module);
        if (!m) throw new ApiError(404, `No module “${module}” in this photo's recipe (get_photo lists them)`);
        if (!PRESET_KINDS.includes(m.kind)) throw new ApiError(400, `${MODULE_TITLES[m.kind]} has no presets`);
        const defined = Object.keys(PRESET_GROUPS[m.kind] ?? {});
        const unknown = (groups ?? []).filter((g) => !defined.includes(g));
        if (unknown.length)
          throw new ApiError(
            400,
            defined.length
              ? `${MODULE_TITLES[m.kind]}'s groups are ${defined.join(', ')}`
              : `${MODULE_TITLES[m.kind]} has no groups: its presets hold all its parameters`,
          );
        if (autoTune && !AUTO_TUNE_KINDS.includes(m.kind))
          throw new ApiError(400, `${MODULE_TITLES[m.kind]} has no auto-tune`);
        const { presets } = await api.get<{ presets: Preset[] }>('/api/presets');
        const same = presets.find((p) => p.type === 'module' && p.moduleKind === m.kind && p.name === name);
        if (same && !replace)
          throw new ApiError(409, `There is a ${MODULE_TITLES[m.kind]} preset “${name}”: replace it?`);
        const payload = modulePresetPayload(
          m.kind,
          m.params as never,
          recipe.shapes,
          groups?.length ? groups : undefined,
          includeMask ? (m.mask ?? undefined) : undefined,
          !!autoTune,
        );
        const saved = await api.post<Preset>('/api/presets', { type: 'module', moduleKind: m.kind, name, payload });
        return json({
          id: saved.id,
          name: saved.name,
          module: m.kind,
          replaced: !!same,
          params: Object.keys(payload.params),
        });
      }),
    );

    server.registerTool(
      'save_style',
      {
        title: 'Save a style',
        description:
          "Save some of a photo's module instances as a style of the user's (list_presets; apply_style applies it): " +
          'by default the enabled ones but crop, retouch and lens, with their masks. A style with that name is ' +
          'replaced only with replace.',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          name: z.string().trim().min(1).max(200),
          modules: z.array(z.string()).optional().describe('Instance ids (get_photo) or kinds to include'),
          autoTune: z
            .array(z.string())
            .optional()
            .describe('Instances (filmic, tone curve) to auto-tune on each photo the style is applied to'),
          replace: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, name, modules, autoTune, replace }) => {
        const recipe = await currentRecipe(api, id);
        const picked = pickInstances(recipe, modules);
        if (!picked.length) throw new ApiError(400, 'Nothing to save: no enabled module but crop, retouch and lens');
        const tuned = picked.filter((m) => autoTune?.includes(m.id) || autoTune?.includes(m.kind));
        const { presets } = await api.get<{ presets: Preset[] }>('/api/presets');
        const same = presets.find((p) => p.type === 'style' && p.name === name);
        if (same && !replace) throw new ApiError(409, `There is a style “${name}”: replace it?`);
        const payload = styleFromRecipe(
          recipe,
          picked.map((m) => m.id),
          { autoTune: Object.fromEntries(tuned.map((m) => [m.id, true])) },
        );
        const saved = await api.post<Preset>('/api/presets', { type: 'style', name, payload });
        return json({ id: saved.id, name: saved.name, modules: picked.map((m) => m.id), replaced: !!same });
      }),
    );

    server.registerTool(
      'rename_preset',
      {
        title: 'Rename a preset or style',
        description: "Rename one of the user's presets or styles (built-in ones can't change).",
        inputSchema: z.object({
          preset: z.string().describe('Its id or name'),
          type: z.enum(['module', 'style']).optional().describe('When a preset and a style share the name'),
          name: z.string().trim().min(1).max(200),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ preset: ref, type, name }) => {
        const { preset } = await ownPreset(ref, type);
        await api.patch(`/api/presets/${preset.id}`, { name });
        return json({ id: preset.id, was: preset.name, name });
      }),
    );

    server.registerTool(
      'rename_lut',
      {
        title: 'Rename a LUT',
        description: "Rename one of the user's LUTs (list_luts; built-in ones can't change). Recipes using it keep it.",
        inputSchema: z.object({ lut: z.string().describe('Its name or id'), name: z.string().trim().min(1).max(200) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ lut, name }) => {
        const found = await ownLut(api, lut);
        await api.patch(`/api/luts/${found.id}`, { name });
        return json({ id: found.lutId, was: found.name, name });
      }),
    );

    server.registerTool(
      'set_crop',
      {
        title: 'Crop a photo',
        description:
          'Crop to a part of the frame as you see it now (view_photo with grid gives positions), and/or to an ' +
          'aspect ratio: the crop grows around its centre to that ratio (so what you framed stays in), then fits ' +
          'inside the photo. reset brings back the whole photo. A new history entry; answers it rendered.',
        inputSchema: z.object({
          id: Uuid,
          rect: Region.optional().describe('[x0, y0, x1, y1] of the frame as view_photo shows it now'),
          aspect: z
            .string()
            .regex(/^(original|\d+(\.\d+)?:\d+(\.\d+)?)$/)
            .optional()
            .describe('"4:5", "1:1", "9:16", "3:2"… (width:height), or "original" (the uncropped photo\'s)'),
          reset: z.boolean().optional().describe('The whole photo again (an aspect, if given, applies to it)'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, rect, aspect, reset }) => {
        if (!rect && !aspect && !reset) throw new ApiError(400, 'Give a rect, an aspect, or reset');
        const frame = await api.get<VersionFrame>(`/api/versions/${id}/frame`);
        let label = '';
        let crop = { x: 0, y: 0, width: 1, height: 1 };
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const geometry = recipe.modules.find((m) => m.kind === 'geometry');
            // The crop is stored in fractions of the uncropped (corrected) frame.
            const c = geometry?.enabled
              ? (geometry.params as { crop: typeof crop }).crop
              : { x: 0, y: 0, width: 1, height: 1 };
            const [a, b] = aspect && aspect !== 'original' ? aspect.split(':').map(Number) : [0, 0];
            const ratio =
              aspect === 'original' ? frame.width / c.width / (frame.height / c.height) : aspect ? a! / b! : undefined;
            crop = cropTo(c, frame, { rect, aspect: ratio, reset });
            label = labelled(reset && !aspect ? 'Crop: reset' : `Crop${aspect ? `: ${aspect}` : ''}`);
            return updateInstance(recipe, 'geometry', geometry?.id ?? 'geometry', {
              enabled: true,
              params: { crop },
            });
          },
        );
        const after = await api.get<VersionFrame>(`/api/versions/${id}/frame`).catch(() => null);
        return afterEdit(api, [id], {
          ...editResult(outcome),
          crop,
          ...(after && { frame: `${after.width}×${after.height}` }),
        });
      }),
    );

    server.registerTool(
      'reset_edits',
      {
        title: 'Reset to the defaults',
        description:
          'Start a photo over from the recipe a new import gets (lens correction, auto-tuned filmic), as a new ' +
          'history entry: undo brings the edits back. To keep them and try something else, create_version instead.',
        inputSchema: z.object({ id: Uuid }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id }) => {
        const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
        if (!d.exif) throw new ApiError(409, 'Not read yet: try again once the photo is rendered');
        const outcome = await editRecipes(api, [id], labelled('Reset to defaults'), () =>
          defaultRecipe(d.exif!, lensfun()),
        );
        return afterEdit(api, [id], editResult(outcome));
      }),
    );

    server.registerTool(
      'create_version',
      {
        title: 'Duplicate a photo (create a version)',
        description:
          "Duplicate a photo into another version, next to this one (as the developer's Versions menu does), to try " +
          'a look without touching it: a copy of ' +
          'it with its edits, or with fromOriginal a fresh start from the default recipe. It keeps the curation ' +
          '(rating, flag, label, tags, title). Answers the new version (its id is what edits take), rendered.',
        inputSchema: z.object({
          id: Uuid.describe('A version of the photo'),
          fromOriginal: z.boolean().optional().describe('Start from the original rather than copy its edits'),
          name: z.string().max(200).optional().describe('The new version\'s name ("Black and white")'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, fromOriginal, name }) => {
        const made = await api.post<PhotoDetail>(`/api/versions/${id}/duplicate`, { fromOriginal: !!fromOriginal });
        if (name) await api.patch(`/api/versions/${made.id}`, { versionName: name });
        return afterEdit(api, [made.id], {
          id: made.id,
          version: `${made.versions.find((v) => v.id === made.id)?.index} of ${made.versions.length}`,
          ...(name && { name }),
          from: fromOriginal ? 'the original' : 'a copy of its edits',
        });
      }),
    );

    server.registerTool(
      'undo',
      {
        title: 'Undo',
        description:
          "Step a photo's history back (steps entries, 1 by default): the entries stay, and redo brings them back.",
        inputSchema: z.object({ id: Uuid, steps: z.number().int().min(1).optional() }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, steps }) => moveHistory(api, id, -(steps ?? 1))),
    );

    server.registerTool(
      'redo',
      {
        title: 'Redo',
        description: "Step a photo's history forward again, over entries undone.",
        inputSchema: z.object({ id: Uuid, steps: z.number().int().min(1).optional() }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, steps }) => moveHistory(api, id, steps ?? 1)),
    );
  }

  // delete ───────────────────────────────────────────────────────────────────
  if (has('delete')) {
    if (has('curate'))
      server.registerTool(
        'merge_photos',
        {
          title: 'Merge JPEGs into their RAW files',
          description:
            "Merge images (a camera's JPEGs, culled and tagged before their RAW files were in the library) into the " +
            'RAW files of the same captures, then move them to the trash. The RAW gets the tags (but leaveTags), ' +
            'the higher rating, and the label, flag, title and description it lacks; its photo goes to the ' +
            "image's collection. The image's edits don't carry over. Checked: the source is an image and the " +
            'target a RAW file of the same camera captured within a second, or it is refused. Give pairs, or find ' +
            "(the images, by ids or filters): each one's RAW is found by capture time, the file names (a date " +
            'prefix ignored) telling apart a burst; those without a single one are answered as unpaired and left ' +
            'alone. All or nothing: a refused pair stops it. Check with dryRun first.',
          inputSchema: z.object({
            pairs: z
              .array(z.object({ source: Uuid.describe('The image (JPEG)'), target: Uuid.describe('Its RAW file') }))
              .min(1)
              .max(500)
              .optional(),
            find: Target.optional().describe('Or the images whose RAW files are to be found'),
            leaveTags: LeaveTags,
            dryRun: DryRun,
          }),
          annotations: { destructiveHint: true, openWorldHint: false },
        },
        handle(async ({ pairs, find, leaveTags, dryRun }) => {
          if (!pairs === !find) return refused('Give either pairs or find');
          const result = await api.post<MergeResult>('/api/versions/merge', {
            ...(pairs && { pairs }),
            ...(find && { find: await apiTarget(api, find) }),
            leaveTags,
            dryRun: !!dryRun,
          } satisfies MergeRequest);
          return json(mergeBrief(result, await collectionPaths(api)));
        }),
      );
    server.registerTool(
      'trash_photos',
      {
        title: 'Move photos to the trash',
        description:
          'Move versions to the trash, by ids or filters (every photo they match). The user can restore them for ' +
          'some days, in the app or with restore_photos; nothing is deleted for good here.',
        inputSchema: z.object({ target: Target }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ target }) => {
        const { trashed } = await api.post<{ trashed: string[] }>('/api/versions/delete', await apiTarget(api, target));
        return json({ trashed: trashed.length, ids: trashed.length <= 500 ? trashed : undefined });
      }),
    );

    server.registerTool(
      'list_trash',
      {
        title: 'List the trash',
        description:
          'Versions in the trash, most recently trashed first, with what moved them there (the app, or an agent by ' +
          'its connection’s name) and when they go for good. With compact, only ' +
          "each one's id, file name and tags, up to 500 a page. How many trashed photos have each tag is in " +
          'list_tags (trashedPhotos).',
        inputSchema: z.object({
          limit: z.number().int().min(1).max(500).optional().describe('At most 100 unless compact (default 50)'),
          offset: z.number().int().min(0).optional(),
          compact: z.boolean().optional().describe('Only ids, file names and tags'),
          tag: z
            .array(z.string())
            .optional()
            .describe('Only versions with all of these tags (paths, "People|Alice"), each with the tags under it'),
          collection: z.array(z.string()).optional().describe(AGENT_FILTER_NOTES.collection!),
        }),
        annotations: read,
      },
      handle(async ({ limit, offset, compact, tag, collection }) => {
        if (!compact && limit && limit > 100) return refused('At most 100 a page, or 500 with compact');
        const filters = {
          ...(tag && { tag }),
          ...(collection && { collection: await collectionIds(api, collection) }),
        };
        const [page, paths] = await Promise.all([
          api.get<TrashPage>(`/api/trash?${queryString({ limit: limit ?? 50, offset, ...filters })}`),
          compact ? undefined : collectionPaths(api),
        ]);
        return json({
          total: page.total,
          photos: page.versions.map((v) =>
            compact
              ? { id: v.id, filename: v.filename, tags: v.tags }
              : { ...brief(v, paths), trashedAt: v.trashedAt, trashedBy: v.trashedBy, deleteAt: v.deleteAt },
          ),
        });
      }),
    );

    server.registerTool(
      'restore_photos',
      {
        title: 'Restore photos from the trash',
        description: 'Put versions back in the library, as they were.',
        inputSchema: z.object({ ids: Ids }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ ids }) => {
        const { restored } = await api.post<{ restored: string[] }>('/api/trash/restore', { ids });
        return json({ restored: restored.length });
      }),
    );

    server.registerTool(
      'delete_tag',
      {
        title: 'Delete a tag',
        description:
          'Remove a tag, and the tags under it, from every photo, those in the trash too (the photos stay). Answers ' +
          'how many changed in the library (photos) and in the trash (trashedPhotos); check with dryRun first.',
        inputSchema: z.object({ tag: z.string(), dryRun: DryRun }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ tag, dryRun }) => tagOperation(api, { op: 'delete', from: tag }, dryRun)),
    );

    server.registerTool(
      'merge_tags',
      {
        title: 'Merge tags',
        description:
          'Merge a tag into another (it and those under it get its name, on every photo, those in the trash too). ' +
          'Answers how many changed in the library (photos) and in the trash (trashedPhotos); dryRun answers it ' +
          'changing nothing.',
        inputSchema: z.object({ from: z.string(), into: z.string(), dryRun: DryRun }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ from, into, dryRun }) => tagOperation(api, { op: 'merge', from, to: into }, dryRun)),
    );

    server.registerTool(
      'merge_collections',
      {
        title: 'Merge collections',
        description:
          'Merge a collection into another: its photos and the collections under it go there, and it is gone.',
        inputSchema: z.object({
          from: z.string().describe('Path or id'),
          into: z.string().describe('Path or id'),
        }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ from, into }) => {
        const [source, target] = [await findCollection(api, from), await findCollection(api, into)];
        await api.post(`/api/collections/${source.found.id}/merge`, { into: target.found.id });
        return json({ merged: source.found.path, into: target.found.path });
      }),
    );

    server.registerTool(
      'delete_saved_search',
      {
        title: 'Delete a saved search',
        description: "Delete one of the user's saved searches (the photos stay as they are).",
        inputSchema: z.object({ search: z.string().describe('Its name or id') }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ search }) => {
        const found = await savedSearch(api, search);
        await api.delete(`/api/filter-presets/${found.id}`);
        return json({ deleted: found.name });
      }),
    );

    server.registerTool(
      'delete_lut',
      {
        title: 'Remove a LUT',
        description:
          "Remove one of the user's LUTs from their list (list_luts). Recipes that use it keep rendering with it.",
        inputSchema: z.object({ lut: z.string().describe('Its name or id') }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ lut }) => {
        const found = await ownLut(api, lut);
        await api.delete(`/api/luts/${found.id}`);
        return json({ removed: found.name });
      }),
    );

    server.registerTool(
      'delete_preset',
      {
        title: 'Delete a preset or style',
        description: "Delete one of the user's presets or styles. Photos it was applied to keep their edits.",
        inputSchema: z.object({
          preset: z.string().describe('Its id or name'),
          type: z.enum(['module', 'style']).optional(),
        }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ preset: ref, type }) => {
        const all = (await api.get<{ presets: Preset[] }>('/api/presets')).presets;
        const named = all.filter(
          (p) => (p.id === ref || p.name.toLowerCase() === ref.toLowerCase()) && (!type || p.type === type),
        );
        if (named.length !== 1)
          throw new ApiError(
            named.length ? 400 : 404,
            named.length ? `Several are called “${ref}”: give the id` : `No preset or style “${ref}” of yours`,
          );
        await api.delete(`/api/presets/${named[0]!.id}`);
        return json({ deleted: named[0]!.name, type: named[0]!.type });
      }),
    );

    server.registerTool(
      'delete_collection',
      {
        title: 'Delete a collection',
        description:
          'Delete a collection and the collections under it. Their photos stay in the library, in no collection ' +
          '(move_to_collection first to keep them sorted). Answers how many photos that leaves without one.',
        inputSchema: z.object({ collection: z.string().describe('Path or id') }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ collection }) => {
        const { found, all } = await findCollection(api, collection);
        const prefix = `${found.path.toLowerCase()}|`;
        const gone = all.filter((c) => c.id === found.id || c.path.toLowerCase().startsWith(prefix));
        await api.delete(`/api/collections/${found.id}`);
        return json({
          deleted: gone.map((c) => c.path),
          photosWithoutCollection: gone.reduce((n, c) => n + c.photos, 0),
        });
      }),
    );
  }
}

/** Move a version's history by `delta` entries (undo: negative). */
async function moveHistory(api: Api, id: string, delta: number): Promise<CallToolResult> {
  const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
  const end = Math.max(0, Math.min(d.history.length, d.historyEnd + delta));
  if (end === d.historyEnd) return refused(delta < 0 ? 'Nothing to undo: this is the original' : 'Nothing to redo');
  await api.post(`/api/versions/${id}/history`, { ops: [{ type: 'goto', end }], baseRevision: d.revision });
  const at = d.history.find((h) => h.seq === end);
  return afterEdit(api, [id], { historyAt: end, current: at?.label ?? 'the original' });
}
