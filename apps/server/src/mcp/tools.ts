/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import type { Facets, Photo, PhotoDetail, TokenScope } from '@rawtisserie/api';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import {
  BUILTIN_PRESETS,
  BUILTIN_STYLES,
  type EditParams,
  MASKABLE_KINDS,
  MODULE_KINDS,
  MODULE_TITLES,
  type ModuleInstance,
  type ModuleKind,
  type Preset,
  SINGLE_INSTANCE_KINDS,
  addInstance,
  applyPresetToRecipe,
  applyStyle,
  canAppendPreset,
  defaultModuleParams,
  forPhoto,
  normalizeEditParams,
  updateInstance,
} from '@rawtisserie/pipeline';
import sharp from 'sharp';
import { z } from 'zod';
import { type Api, ApiError, queryString } from './api.ts';
import { describeModule } from './modules.ts';

export const INSTRUCTIONS = `RAWtisserie is a photo library and RAW developer. Its library lists versions of photos
(a photo can have several versions, each with its own curation and edits); a version's id is what tools take as "id".
Find photos with search_photos (filters as in the library's sidebar) and look at them with view_photo.
Tags are paths whose levels are separated by "|" ("People|Alice"); collections are folders, given by path too ("2024|Japan").
Edits are a recipe: a list of module instances (exposure, filmic, colour balance…), each with parameters. Every edit
is a history entry the user can undo in the app. Read describe_module before setting a module's parameters.
Actions on many photos can take a filter instead of ids: they then apply to every photo it matches, so check the count
with search_photos first.`;

// ── Inputs ──────────────────────────────────────────────────────────────────

const Uuid = z.uuid();
const Ids = z.array(Uuid).min(1).max(500);

const Filters = z
  .object({
    text: z.string().optional().describe('Words in the file name, title, description, camera, lens or tags'),
    tags: z
      .array(z.string())
      .optional()
      .describe('Tags it must have; a tag also finds those under it ("People" finds "People|Alice")'),
    tagsMatch: z
      .enum(['all', 'any'])
      .optional()
      .describe('Whether it must have all of `tags` (the default) or any of them'),
    notTags: z.array(z.string()).optional().describe('Tags (and those under them) it must not have'),
    untagged: z.boolean().optional().describe('Only photos without any tag'),
    ratingMin: z.number().int().min(0).max(5).optional(),
    ratings: z.array(z.number().int().min(0).max(5)).optional().describe('Any of these ratings (0: unrated)'),
    flags: z.array(z.enum(['picked', 'rejected', 'unflagged'])).optional(),
    colorLabels: z.array(z.enum(['red', 'yellow', 'green', 'blue', 'purple'])).optional(),
    cameras: z.array(z.string()).optional().describe('Camera models, as library_overview lists them'),
    lenses: z.array(z.string()).optional(),
    formats: z.array(z.string()).optional().describe('File formats ("ARW", "JPEG"…) or "raw" / "image"'),
    from: z.string().optional().describe('Captured at or after (ISO date or date-time)'),
    to: z.string().optional().describe('Captured at or before (ISO date or date-time)'),
    edited: z.boolean().optional(),
    collections: z
      .array(z.string())
      .optional()
      .describe('Collections by path ("2024|Japan") or id, each with those under it; "none" for photos in none'),
    isoMin: z.number().optional(),
    isoMax: z.number().optional(),
    focalMin: z.number().optional().describe('mm'),
    focalMax: z.number().optional(),
    apertureMin: z.number().optional().describe('f-number'),
    apertureMax: z.number().optional(),
  })
  .describe('Filters as in the library: every one given must match');
type Filters = z.infer<typeof Filters>;

const Target = z
  .object({
    ids: Ids.optional().describe('Versions by id'),
    filters: Filters.optional().describe('Or every version these filters match'),
  })
  .refine((t) => !!t.ids !== !!t.filters, 'Give either ids or filters');
type Target = z.infer<typeof Target>;

const SORTS = ['capturedDesc', 'capturedAsc', 'importedDesc', 'ratingDesc', 'filename'] as const;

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

/** The library's query string for `filters`. */
async function filterQuery(api: Api, f: Filters): Promise<string> {
  const parentOf = (tag: string) => (tag.includes('|') ? tag.slice(0, tag.lastIndexOf('|')) : '|');
  return queryString({
    q: f.text,
    tag: f.tags,
    tagAny: f.tagsMatch === 'any' ? [...new Set((f.tags ?? []).map(parentOf))] : undefined,
    notTag: f.notTags,
    untagged: f.untagged ? 'true' : undefined,
    ratingMin: f.ratingMin,
    rating: f.ratings,
    flag: f.flags,
    colorLabel: f.colorLabels,
    camera: f.cameras,
    lens: f.lenses,
    format: f.formats,
    from: f.from,
    to: f.to,
    edited: f.edited === undefined ? undefined : String(f.edited),
    collection: f.collections && (await collectionIds(api, f.collections)),
    isoMin: f.isoMin,
    isoMax: f.isoMax,
    focalMin: f.focalMin,
    focalMax: f.focalMax,
    apertureMin: f.apertureMin,
    apertureMax: f.apertureMax,
  });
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

/** A version as an agent reads it in a list: what tells photos apart, without the URLs. */
function brief(p: Photo, paths?: Map<string, string>) {
  return {
    id: p.id,
    filename: p.filename,
    ...(p.versionCount > 1 && { version: `${p.versionIndex} of ${p.versionCount}`, versionName: p.versionName }),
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
    ...(m.mask && { masked: true }),
    ...(m.autoTune && { autoTunePending: true }),
  };
}

const short = (value: unknown) => {
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}…` : text;
};

// ── Tools ───────────────────────────────────────────────────────────────────

export function registerTools(server: McpServer, api: Api, scopes: readonly TokenScope[], agent: string) {
  const has = (scope: TokenScope) => scopes.includes(scope);
  /** History labels say the agent made the entry, by its token's name. */
  const labelled = (label: string) => `${label} (${agent})`;
  const read = { readOnlyHint: true, openWorldHint: false } as const;

  // read ─────────────────────────────────────────────────────────────────────
  if (has('read')) {
    server.registerTool(
      'search_photos',
      {
        title: 'Search photos',
        description:
          'Photos (versions) of the library matching the filters, with their metadata and curation. ' +
          'Answers the total and a page of them.',
        inputSchema: z.object({
          filters: Filters.optional(),
          sort: z.enum(SORTS).optional().describe('Newest captured first by default'),
          limit: z.number().int().min(1).max(100).optional().describe('Default 50'),
          offset: z.number().int().min(0).optional(),
        }),
        annotations: read,
      },
      handle(async ({ filters, sort, limit, offset }) => {
        const query = `${await filterQuery(api, filters ?? {})}&${queryString({ sort, limit: limit ?? 50, offset })}`;
        const [page, paths] = await Promise.all([
          api.get<{ versions: Photo[]; total: number }>(`/api/versions?${query}`),
          collectionPaths(api),
        ]);
        return json({ total: page.total, offset: offset ?? 0, photos: page.versions.map((p) => brief(p, paths)) });
      }),
    );

    server.registerTool(
      'library_overview',
      {
        title: 'Library overview',
        description:
          'Counts under the filters (or of the whole library): per tag, camera, lens, file format, rating and ' +
          'collection, the capture dates and settings they span, and how many have no tag.',
        inputSchema: z.object({ filters: Filters.optional() }),
        annotations: read,
      },
      handle(async ({ filters }) => {
        const [facets, pathOf] = await Promise.all([
          api.get<Facets>(`/api/versions/facets?${await filterQuery(api, filters ?? {})}`),
          collectionPaths(api),
        ]);
        return json({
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
          'recipe (each module instance with its parameters).',
        inputSchema: z.object({ id: Uuid }),
        annotations: read,
      },
      handle(async ({ id }) => {
        const [d, paths] = await Promise.all([api.get<PhotoDetail>(`/api/versions/${id}`), collectionPaths(api)]);
        const recipe = d.editParams;
        return json({
          ...brief(d, paths),
          metadata: d.exif,
          versions: d.versions.map((v) => ({ id: v.id, name: v.name, index: v.index, edited: v.edited })),
          history: d.history.map((h) => ({ step: h.seq, label: h.label, at: h.createdAt })),
          historyAt: d.historyEnd,
          historyNote:
            d.historyEnd < d.history.length ? 'Steps after historyAt are undone (redo brings them back).' : undefined,
          recipe: recipe
            ? recipe.modules.map((m) => instanceBrief(m, recipe))
            : 'The original (no edits yet): get it with view_photo, edits start from the default recipe.',
        });
      }),
    );

    server.registerTool(
      'view_photo',
      {
        title: 'View a photo',
        description: 'A version as it looks with its edits (its preview), as a JPEG image.',
        inputSchema: z.object({
          id: Uuid,
          size: z.number().int().min(256).max(2048).optional().describe('Long side in pixels, 1024 by default'),
        }),
        annotations: read,
      },
      handle(async ({ id, size }) => {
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
      'list_tags',
      {
        title: 'List tags',
        description:
          'Every tag of the library (each level of the paths), with how many photos have it or one under it.',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const { levels, own } = await api.get<{
          levels: { value: string; photos: number }[];
          own: { tag: string }[];
        }>('/api/tags/manage');
        const counts = new Map(levels.filter((l) => l.photos > 0).map((l) => [l.value, l.photos]));
        for (const { tag } of own) if (!counts.has(tag)) counts.set(tag, 0);
        return json([...counts].sort(([a], [b]) => a.localeCompare(b)).map(([tag, photos]) => ({ tag, photos })));
      }),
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
              (MASKABLE_KINDS.includes(kind) ? ', maskable (masks are drawn in the app)' : '') +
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
        title: 'Rate, flag, label or tag photos',
        description:
          'Set the rating, flag or colour label of photos, and add or remove tags, by ids or by filters (every ' +
          'photo they match). Answers how many changed.',
        inputSchema: z.object({
          target: Target,
          rating: z.number().int().min(0).max(5).optional().describe('0 clears it'),
          flag: z.enum(['picked', 'rejected']).nullable().optional().describe('null unflags'),
          colorLabel: z.enum(['red', 'yellow', 'green', 'blue', 'purple']).nullable().optional(),
          addTags: z.array(z.string()).optional().describe('Paths, levels separated by "|"'),
          removeTags: z.array(z.string()).optional(),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ target, ...patch }) => {
        const { count } = await api.post<{ count: number }>('/api/versions/bulk', {
          ...(await apiTarget(api, target)),
          patch,
        });
        return json({ changed: count });
      }),
    );

    server.registerTool(
      'set_photo_text',
      {
        title: 'Title and describe a photo',
        description: 'Set the title, description or version name of one version (null clears).',
        inputSchema: z.object({
          id: Uuid,
          title: z.string().max(500).nullable().optional(),
          description: z.string().max(10_000).nullable().optional(),
          versionName: z.string().max(200).nullable().optional(),
        }),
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
        let collectionId: string | null = null;
        if (collection !== null) {
          if (Uuid.safeParse(collection).success) collectionId = collection;
          else {
            const all = await collections(api);
            let parentId: string | null = null;
            let path = '';
            for (const name of collection.split('|').map((n) => n.trim())) {
              path = path ? `${path}|${name}` : name;
              const found = all.find((c) => c.path.toLowerCase() === path.toLowerCase());
              parentId = found ? found.id : (await api.post<{ id: string }>('/api/collections', { name, parentId })).id;
            }
            collectionId = parentId;
          }
        }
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
          'every photo. Merging into a tag that exists needs the delete scope (merge_tags).',
        inputSchema: z.object({ from: z.string(), to: z.string() }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ from, to }) => {
        const { levels, own } = await api.get<{ levels: { value: string }[]; own: { tag: string }[] }>(
          '/api/tags/manage',
        );
        if ([...levels.map((l) => l.value), ...own.map((o) => o.tag)].includes(to))
          return refused(`“${to}” exists: renaming onto it merges them (merge_tags)`);
        return json(await api.post('/api/tags/rename', { from, to }));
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
        const kindOf = (r: EditParams) =>
          (MODULE_KINDS as readonly string[]).includes(module)
            ? (module as ModuleKind)
            : r.modules.find((m) => m.id === module)?.kind;
        let label = '';
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const kind = kindOf(recipe);
            if (!kind) throw new ApiError(404, `No module “${module}” in this photo's recipe (get_photo lists them)`);
            let next = recipe;
            let instanceId = (MODULE_KINDS as readonly string[]).includes(module)
              ? (recipe.modules.find((m) => m.kind === kind)?.id ?? kind)
              : module;
            if (newInstance) {
              const last = recipe.modules.filter((m) => m.kind === kind).at(-1);
              if (SINGLE_INSTANCE_KINDS.includes(kind))
                throw new ApiError(400, `${MODULE_TITLES[kind]} has one instance at most`);
              if (last) {
                next = addInstance(recipe, last.id);
                instanceId = next.modules.find((m) => m.kind === kind && !recipe.modules.includes(m))!.id;
              }
            }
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
              if (JSON.stringify(kept) !== JSON.stringify(value))
                problems.push(
                  `${key}: ${short(value)} isn't valid (describe_module ${kind}); it would be ${short(kept)}`,
                );
            }
            if (problems.length) throw new ApiError(400, problems.join('\n'));
            const what = Object.entries(params ?? {}).map(([k, v]) => `${k} ${short(v)}`);
            if (enabled !== undefined) what.unshift(enabled ? 'on' : 'off');
            label = labelled(
              `${MODULE_TITLES[kind]}${newInstance ? ' (new instance)' : ''}: ${what.join(', ') || 'added'}`,
            );
            return normalized;
          },
        );
        return afterEdit(api, [id], editResult(outcome));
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
        description: 'Versions in the trash, most recently trashed first, with when they go for good.',
        inputSchema: z.object({
          limit: z.number().int().min(1).max(100).optional(),
          offset: z.number().int().min(0).optional(),
        }),
        annotations: read,
      },
      handle(async ({ limit, offset }) => {
        const [page, paths] = await Promise.all([
          api.get<{ versions: (Photo & { trashedAt: string; deleteAt: string })[]; total: number }>(
            `/api/trash?${queryString({ limit: limit ?? 50, offset })}`,
          ),
          collectionPaths(api),
        ]);
        return json({
          total: page.total,
          photos: page.versions.map((v) => ({ ...brief(v, paths), trashedAt: v.trashedAt, deleteAt: v.deleteAt })),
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
        description: 'Remove a tag, and the tags under it, from every photo (the photos stay).',
        inputSchema: z.object({ tag: z.string() }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ tag }) =>
        json({ photosChanged: (await api.post<{ versions: number }>('/api/tags/delete', { tag })).versions }),
      ),
    );

    server.registerTool(
      'merge_tags',
      {
        title: 'Merge tags',
        description: 'Merge a tag into another (it and those under it get its name, on every photo).',
        inputSchema: z.object({ from: z.string(), into: z.string() }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ from, into }) =>
        json({
          photosChanged: (await api.post<{ versions: number }>('/api/tags/rename', { from, to: into })).versions,
        }),
      ),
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
