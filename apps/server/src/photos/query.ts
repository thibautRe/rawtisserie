/** Library filtering: query-string → SQL conditions over `versions v JOIN photos p` (trash left out). */
import {
  FLAG_FILTERS,
  LIBRARY_SORTS,
  type LibrarySort,
  FORMAT_GROUPS,
  FORMAT_SPELLINGS,
  IMAGE_FORMATS,
  MAX_FILTER_IDS,
  type Target as ApiTarget,
} from '@rawtisserie/api';
import { sql, type SQLQuery } from '@databases/pg';
import { z } from 'zod';
import { badRequest } from '../errors.ts';
import { describedBy, describedScore, describedSearch, lastDescribedSearch } from '../embeddings/search.ts';
import { collectionSubtree, collectionsNamedLike } from './collections.ts';
import { SEPARATOR } from './tags.ts';

const list = z.preprocess(
  (v) => (v === undefined || v === '' ? undefined : [v].flat()),
  z.array(z.string()).optional(),
);
const num = z.coerce.number().optional();
const FLAGS = FLAG_FILTERS;
/** The flags to show (any combination; none: all). `notRejected`, from older links: picked or unflagged. */
const flags = z.preprocess(
  (v) =>
    v === undefined || v === ''
      ? undefined
      : [v].flat().flatMap((f) => (f === 'notRejected' ? ['picked', 'unflagged'] : [f])),
  z.array(z.enum(FLAGS)).optional(),
);

/** `tagAny`'s name for the group of top-level tags (a tag's path is never empty). */
export const TOP_LEVEL = '|';

/** `collection`'s value for photos in no collection. */
export const NO_COLLECTION = 'none';

export const PhotoFilters = z.object({
  q: z
    .string()
    .trim()
    .optional()
    .describe(
      'Words in the file name, title, description, camera, lens, tags or collections (a collection finds the photos under it too), and a description of what photos show ("a cat on a sofa", in any language): photos matching the text first with the relevance sort, then those the description fits best. Prefixes search one field only, without the description: tag:, file:, camera:, lens:, collection: (quote values with spaces: tag:"New York")',
    ),
  /** Original file names without their extension, any of them, case ignored. */
  stem: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : [v].flat()), z.array(z.string()).max(500).optional())
    .describe(
      'File names without their extension, any of them, case ignored ("SWE00788" finds SWE00788.ARW and SWE00788.JPG)',
    ),
  camera: list.describe('Camera models, any of them (as library_overview lists them)'),
  lens: list.describe('Lenses, any of them'),
  /** File formats (`fileFormat`'s names) or their groups (`raw`, `image`): any of them. */
  format: list.describe('File formats ("ARW", "JPEG"…) or their groups ("raw", "image"), any of them'),
  /**
   * Tags a version must have (it or one under it: `People` finds `People|Alice`). They
   * go in groups by parent: all of a group's, unless its parent is in `tagAny` (any of
   * them; `TOP_LEVEL` for the top-level tags); every group must match.
   */
  tag: list.describe(
    'Tags it must have (a tag finds those under it: "People" finds "People|Alice"). In groups by parent: all of ' +
      "a group's, unless its parent is in tagAny",
  ),
  /**
   * Tags it must not have, nor any under them, except under the tags it must have:
   * `tag=People|Alice&notTag=People` is Alice and nobody else.
   */
  notTag: list.describe(
    'Tags it must not have, nor any under them, except under the tags it must have ("People|Alice" with notTag ' +
      '"People": Alice and nobody else)',
  ),
  tagAny: list.describe(
    'Parents whose tags in tag are alternatives (any of them rather than all); "|" for the top-level tags',
  ),
  /** Only versions without any tag. */
  untagged: z.enum(['true']).optional().describe('Only versions without any tag'),
  ratingMin: z.coerce.number().int().min(0).max(5).optional().describe('At least this rating'),
  /** Any of these ratings (0: none). */
  rating: z
    .preprocess(
      (v) => (v === undefined || v === '' ? undefined : [v].flat()),
      z.array(z.coerce.number().int().min(0).max(5)).max(6).optional(),
    )
    .describe('Any of these ratings (0: unrated)'),
  flag: flags.describe('Any of these flags: picked, rejected, unflagged'),
  colorLabel: list.describe('Any of these colour labels'),
  isoMin: num.describe('ISO at least'),
  isoMax: num.describe('ISO at most'),
  focalMin: num.describe('Focal length at least, mm'),
  focalMax: num.describe('Focal length at most, mm'),
  apertureMin: num.describe('f-number at least'),
  apertureMax: num.describe('f-number at most'),
  from: z.coerce.date().optional().describe('Captured at or after (ISO date or date-time)'),
  to: z.coerce.date().optional().describe('Captured at or before (ISO date or date-time)'),
  edited: z.enum(['true', 'false']).optional().describe('Edited or not'),
  /** Only versions of photos with more than one version in the library. */
  severalVersions: z.enum(['true']).optional().describe('Only photos with more than one version'),
  /**
   * Photos in any of these collections (or under one), `none` for those in none
   * (`collections.ts`).
   */
  collection: z
    .preprocess(
      (v) => (v === undefined || v === '' ? undefined : [v].flat()),
      z
        .array(z.union([z.uuid(), z.literal(NO_COLLECTION)]))
        .max(500)
        .optional(),
    )
    .describe('In any of these collections, each with those under it; "none" for photos in none'),
  /** Only these versions ("Show only these": a set of photos picked in the library). */
  id: z
    .preprocess(
      (v) => (v === undefined || v === '' ? undefined : [v].flat()),
      z.array(z.uuid()).max(MAX_FILTER_IDS).optional(),
    )
    .describe('Only these versions, by id'),
  /** The versions some imports created (`versions.import_id`). */
  import: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : [v].flat()), z.array(z.uuid()).max(100).optional())
    .describe('Only the versions these imports created'),
});
export type PhotoFilters = z.infer<typeof PhotoFilters>;

/**
 * Capture times tie within a burst: many cameras (Sony's) record whole seconds only. The
 * file name's counter orders those, in the same direction as the date.
 */
const FIXED_SORTS: Record<Exclude<LibrarySort, 'random' | 'relevance'>, SQLQuery> = {
  capturedDesc: sql`p.captured_at DESC NULLS LAST, p.original_filename DESC, p.id, v.position, v.id`,
  capturedAsc: sql`p.captured_at ASC NULLS LAST, p.original_filename, p.id, v.position, v.id`,
  importedDesc: sql`p.created_at DESC, p.original_filename DESC, p.id, v.position, v.id`,
  ratingDesc: sql`v.rating DESC, p.captured_at DESC NULLS LAST, p.original_filename DESC, p.id, v.position, v.id`,
  // The last change to the history, of the versions that are edited (`edited_at` also
  // moves when the developer writes a new photo's automatic entry); the others last.
  editedDesc: sql`CASE WHEN v.edited THEN v.edited_at END DESC NULLS LAST, p.captured_at DESC NULLS LAST, p.original_filename DESC, p.id, v.position, v.id`,
  filename: sql`p.original_filename, p.id, v.position, v.id`,
};

/** Every sort (`LIBRARY_SORTS`). */
export const SORT_VALUES = LIBRARY_SORTS.map((s) => s.value) as [LibrarySort, ...LibrarySort[]];

/**
 * A list's ORDER BY. `random` shuffles by a hash of the seed and the version: the same
 * seed gives the same order, so pages (`offset`), positions and the film roll agree,
 * and a new seed shuffles again.
 */
export function orderBy(
  owner: string | Scope,
  { sort, seed, q }: { sort: LibrarySort; seed?: string | undefined; q?: string | undefined },
): SQLQuery {
  if (sort === 'random') return sql`md5(${seed ?? ''}::text || v.id::text), v.id`;
  if (sort === 'relevance') return relevance(owner, q);
  return FIXED_SORTS[sort];
}

/**
 * `relevance`: with a search, the versions whose text it's in first, then by how well its
 * description fits them (`whereClause` searched it before, so it's at hand); then, and
 * without one, newest first.
 */
function relevance(owner: string | Scope, q: string | undefined): SQLQuery {
  const { text } = parseSearch(q ?? '');
  if (!text) return FIXED_SORTS.capturedDesc;
  const { ownerId, hideMetadata } = typeof owner === 'string' ? { ownerId: owner } : owner;
  const described = lastDescribedSearch(ownerId, text);
  return sql.join(
    [
      sql`(${textCondition(ownerId, text, !!hideMetadata)}) IS TRUE DESC`,
      ...(described ? [sql`${describedScore(described)} DESC NULLS LAST`] : []),
      FIXED_SORTS.capturedDesc,
    ],
    sql`, `,
  );
}

/** `random`'s seed: a short word, any one. */
export const SortSeed = z
  .string()
  .max(32)
  .regex(/^[\w-]*$/)
  .optional()
  .describe('For the random sort: the same seed gives the same order (keep it to page through), another reshuffles');

export const PhotoListQuery = PhotoFilters.extend({
  // Without a search, the same order as `capturedDesc`.
  sort: z.enum(SORT_VALUES).default('relevance'),
  seed: SortSeed,
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * The original's extension, lower case (null without one). Not a regular expression: the
 * formats' counts read it for every version in scope, and one made them ten times slower.
 */
const EXTENSION = sql`(CASE WHEN strpos(p.original_filename, '.') > 0
  THEN lower(reverse(split_part(reverse(p.original_filename), '.', 1))) END)`;

/** The original's name without its extension. */
export const STEM = sql`regexp_replace(p.original_filename, '\\.[^.]*$', '')`;

/** A photo's file format, as `fileFormat` (`@rawtisserie/api`) names it: '' without an extension. */
export const FILE_FORMAT = sql`coalesce(CASE ${EXTENSION} ${sql.join(
  Object.entries(FORMAT_SPELLINGS).map(([ext, name]) => sql`WHEN ${ext} THEN ${name}`),
  sql` `,
)} ELSE upper(${EXTENSION}) END, '')`;

/** `format`'s condition: any of its formats, or of the formats in its groups. */
function formatCondition(formats: string[]): SQLQuery {
  const named = formats.filter((f) => !(f in FORMAT_GROUPS));
  const either = [
    ...(named.length ? [sql`${FILE_FORMAT} = ANY(${named}::text[])`] : []),
    ...(formats.includes('image') ? [sql`${FILE_FORMAT} = ANY(${IMAGE_FORMATS}::text[])`] : []),
    ...(formats.includes('raw') ? [sql`NOT (${FILE_FORMAT} = ANY(${IMAGE_FORMATS}::text[]))`] : []),
  ];
  return sql`(${sql.join(either, sql` OR `)})`;
}

/**
 * Whose library a request reads, and within what (roadmap 8.18): one's own is just the
 * owner; a share's is its owner's library within the share's filters, under which the
 * viewer's own filters go. Every read of the library through a share goes through it
 * (`whereClause`), so nothing outside the share is counted, listed or served.
 */
export interface Scope {
  ownerId: string;
  /** A share's filters (`ShareFilters`): only what they match is in scope. */
  within?: PhotoFilters;
  /**
   * A share that doesn't show its photos' curation and filing (`shares.show_metadata`):
   * the audience's filters by them are left out, its search doesn't read tags or collections, and
   * sorting by rating sorts by capture time (`listSort`). The share's own filters still apply.
   */
  hideMetadata?: boolean;
}

/** The filters by curation and filing, which a share without its metadata leaves out. */
const METADATA_FILTERS = [
  'tag',
  'notTag',
  'tagAny',
  'untagged',
  'ratingMin',
  'rating',
  'flag',
  'colorLabel',
  'collection',
] as const satisfies readonly (keyof PhotoFilters)[];

/** `f` without its filters by curation and filing. */
export function withoutMetadata<F extends PhotoFilters>(f: F): F {
  const rest = { ...f };
  for (const key of METADATA_FILTERS) delete rest[key];
  return rest;
}

/** The sort a list in `scope` is in: by rating only where the ratings show. */
export function listSort<Q extends { sort: LibrarySort }>(scope: Scope, q: Q): Q {
  return scope.hideMetadata && q.sort === 'ratingDesc' ? { ...q, sort: 'capturedDesc' } : q;
}

/** A share's filters: the library's, with more versions by id (a hand-picked share isn't in an address). */
export const ShareFilters = PhotoFilters.extend({
  id: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : [v].flat()), z.array(z.uuid()).max(5000).optional())
    .describe('Only these versions, by id'),
});

/** A share's stored query string, parsed (`ShareFilters`). */
export function parseShareQuery(query: string): PhotoFilters {
  return ShareFilters.parse(queryFields(query));
}

/**
 * The search's fields (`PhotoFilters.q`): `tag:x`, `file:x`… search that field only, and
 * the rest is text, searched in every field and as a description of what photos show.
 */
export const SEARCH_FIELDS = ['tag', 'file', 'camera', 'lens', 'collection'] as const;
type SearchField = (typeof SEARCH_FIELDS)[number];
const FIELD = new RegExp(`(?<=^|\\s)(${SEARCH_FIELDS.join('|')}):(?:"([^"]*)"?|(\\S+))`, 'gi');

/** A search (`q`) as its fields' values and its text. */
export function parseSearch(q: string): { text: string; fields: [SearchField, string][] } {
  const fields: [SearchField, string][] = [];
  const text = q.replace(FIELD, (_, field: string, quoted?: string, word?: string) => {
    const value = (quoted ?? word ?? '').trim();
    if (value) fields.push([field.toLowerCase() as SearchField, value]);
    return ' ';
  });
  return { text: text.trim().replace(/\s+/g, ' '), fields };
}

const likeOf = (value: string) => `%${value.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const tagLike = (like: string) => sql`EXISTS (SELECT 1 FROM unnest(v.tags) t WHERE t ILIKE ${like})`;
/** A collection's name finds the photos in it and under it. */
const collectionLike = (ownerId: string, like: string) =>
  sql`p.collection_id IN ${collectionsNamedLike(ownerId, like)}`;

/** `text` is in one of the version's fields (tags and collections only where they show). */
function textCondition(ownerId: string, text: string, hideMetadata: boolean): SQLQuery {
  const like = likeOf(text);
  const filed = hideMetadata ? sql`` : sql` OR ${tagLike(like)} OR ${collectionLike(ownerId, like)}`;
  return sql`(p.original_filename ILIKE ${like} OR v.name ILIKE ${like} OR v.title ILIKE ${like}
    OR v.description ILIKE ${like} OR p.camera_model ILIKE ${like} OR p.lens ILIKE ${like}${filed})`;
}

/** One field's value (`tag:x`), or null for a field that doesn't show (a share without metadata). */
function fieldCondition(ownerId: string, field: SearchField, value: string, hideMetadata: boolean): SQLQuery | null {
  const like = likeOf(value);
  switch (field) {
    case 'tag':
      return hideMetadata ? null : tagLike(like);
    case 'collection':
      return hideMetadata ? null : collectionLike(ownerId, like);
    case 'file':
      return sql`p.original_filename ILIKE ${like}`;
    case 'camera':
      return sql`p.camera_model ILIKE ${like}`;
    case 'lens':
      return sql`p.lens ILIKE ${like}`;
  }
}

/** The search's conditions: every field's, and its text in a field or describing the photo. */
async function searchConditions(ownerId: string, q: string, hideMetadata: boolean): Promise<SQLQuery[]> {
  const { text, fields } = parseSearch(q);
  const c = fields.flatMap(([field, value]) => fieldCondition(ownerId, field, value, hideMetadata) ?? []);
  if (text) {
    const described = await describedSearch(ownerId, text);
    const inText = textCondition(ownerId, text, hideMetadata);
    c.push(described ? sql`(${inText} OR ${describedBy(described)})` : inText);
  }
  return c;
}

/**
 * The filters as a condition over `versions v JOIN photos p` (`VERSIONS_FROM`), in the
 * owner's library or a share's scope. Async: a search by description embeds its text first.
 */
export async function whereClause(owner: string | Scope, filters: PhotoFilters): Promise<SQLQuery> {
  const { ownerId, within, hideMetadata } = typeof owner === 'string' ? { ownerId: owner } : owner;
  const f = hideMetadata ? withoutMetadata(filters) : filters;
  const c: SQLQuery[] = [sql`p.owner_id = ${ownerId}`, sql`v.trashed_at IS NULL`];
  if (within) c.push(sql`(${await whereClause(ownerId, within)})`);
  if (f.q) c.push(...(await searchConditions(ownerId, f.q, !!hideMetadata)));
  if (f.stem?.length) c.push(sql`lower(${STEM}) = ANY(${f.stem.map((n) => n.toLowerCase())}::text[])`);
  if (f.camera?.length) c.push(sql`p.camera_model = ANY(${f.camera})`);
  if (f.lens?.length) c.push(sql`p.lens = ANY(${f.lens})`);
  if (f.format?.length) c.push(formatCondition(f.format));
  c.push(...tagConditions(f));
  if (f.untagged) c.push(sql`cardinality(v.tags) = 0`);
  if (f.colorLabel?.length) c.push(sql`v.color_label = ANY(${f.colorLabel})`);
  if (f.ratingMin) c.push(sql`v.rating >= ${f.ratingMin}`);
  if (f.rating?.length) c.push(sql`v.rating = ANY(${f.rating}::int[])`);
  if (f.flag?.length && !FLAGS.every((flag) => f.flag!.includes(flag))) {
    const set = f.flag.filter((flag) => flag !== 'unflagged');
    c.push(f.flag.includes('unflagged') ? sql`(v.flag IS NULL OR v.flag = ANY(${set}))` : sql`v.flag = ANY(${set})`);
  }
  if (f.isoMin !== undefined) c.push(sql`p.iso >= ${f.isoMin}`);
  if (f.isoMax !== undefined) c.push(sql`p.iso <= ${f.isoMax}`);
  if (f.focalMin !== undefined) c.push(sql`p.focal_length >= ${f.focalMin}`);
  if (f.focalMax !== undefined) c.push(sql`p.focal_length <= ${f.focalMax}`);
  if (f.apertureMin !== undefined) c.push(sql`p.f_number >= ${f.apertureMin}`);
  if (f.apertureMax !== undefined) c.push(sql`p.f_number <= ${f.apertureMax}`);
  if (f.from) c.push(sql`p.captured_at >= ${f.from}`);
  if (f.to) c.push(sql`p.captured_at <= ${f.to}`);
  if (f.edited === 'true') c.push(sql`v.edited`);
  if (f.edited === 'false') c.push(sql`NOT v.edited`);
  if (f.severalVersions)
    c.push(
      sql`EXISTS (SELECT 1 FROM versions s WHERE s.photo_id = v.photo_id AND s.id <> v.id AND s.trashed_at IS NULL)`,
    );
  if (f.import?.length) c.push(sql`v.import_id = ANY(${f.import})`);
  if (f.id?.length) c.push(sql`v.id = ANY(${f.id}::uuid[])`);
  if (f.collection?.length) c.push(collectionCondition(ownerId, f.collection));
  return sql.join(c, sql` AND `);
}

/** In any of `collection` (each with those under it; `NO_COLLECTION`: in none): `PhotoFilters.collection`. */
export function collectionCondition(ownerId: string, collection: readonly string[]): SQLQuery {
  const ids = collection.filter((id) => id !== NO_COLLECTION);
  const either = [
    ...(ids.length ? [sql`p.collection_id IN ${collectionSubtree(ownerId, ids)}`] : []),
    ...(collection.includes(NO_COLLECTION) ? [sql`p.collection_id IS NULL`] : []),
  ];
  return sql`(${sql.join(either, sql` OR `)})`;
}

const parentOf = (tag: string) => {
  const at = tag.lastIndexOf(SEPARATOR);
  return at < 0 ? TOP_LEVEL : tag.slice(0, at);
};
const isUnder = (tag: string, parent: string) => tag.startsWith(`${parent}${SEPARATOR}`);
/** `t` (in scope) is one of `tags` or under one of them. */
const inAny = (tags: string[]) =>
  sql`(t = ANY(${tags}::text[]) OR EXISTS (SELECT 1 FROM unnest(${tags}::text[]) i WHERE starts_with(t, i || ${SEPARATOR})))`;

/** The tag filters (roadmap 8.12): see `PhotoFilters.tag` and `notTag`. */
export function tagConditions(f: PhotoFilters): SQLQuery[] {
  const c: SQLQuery[] = [];
  const included = [...new Set(f.tag ?? [])];
  const groups = new Map<string, string[]>();
  for (const tag of included) groups.set(parentOf(tag), [...(groups.get(parentOf(tag)) ?? []), tag]);
  const any = new Set(f.tagAny ?? []);
  for (const [parent, tags] of groups) {
    const each = any.has(parent) ? [tags] : tags.map((t) => [t]);
    for (const set of each) c.push(sql`EXISTS (SELECT 1 FROM unnest(v.tags) t WHERE ${inAny(set)})`);
  }
  for (const tag of new Set(f.notTag ?? [])) {
    // The tags asked for under it stay allowed.
    const kept = included.filter((t) => isUnder(t, tag));
    c.push(sql`NOT EXISTS (SELECT 1 FROM unnest(v.tags) t WHERE ${inAny([tag])}
      ${kept.length ? sql`AND NOT ${inAny(kept)}` : sql``})`);
  }
  return c;
}

/** The library's own query string (filters and sort, as in its address), parsed like `/api/versions`'s. */
export function parseLibraryQuery(query: string) {
  return PhotoListQuery.omit({ limit: true, offset: true }).parse(queryFields(query));
}

function queryFields(query: string) {
  const params = new URLSearchParams(query);
  const fields: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    fields[key] = values.length > 1 ? values : values[0]!;
  }
  return fields;
}

/** The most versions the library keeps listed outside its filters (`keep`). */
export const MAX_KEPT = 5000;
/**
 * Versions the library changed since it applied its filters: listed whether they match
 * or not, as the loupe does, until the filters are applied again.
 */
export const Kept = z.array(z.uuid()).max(MAX_KEPT);

/** `whereClause`, and the versions kept (`Kept`) among the owner's outside the trash. */
export async function listClause(
  ownerId: string,
  f: PhotoFilters,
  keep: readonly string[] | undefined,
): Promise<SQLQuery> {
  const where = await whereClause(ownerId, f);
  if (!keep?.length) return where;
  return sql`(${where} OR (p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND v.id = ANY(${keep}::uuid[])))`;
}

/** A page of the library with versions kept (`POST /api/versions/list`): the query string, and the ids. */
export const ListRequest = z.object({ query: z.string().max(20_000), keep: Kept });

/** The library's query string with paging (`/api/versions`'), parsed. */
export function parseListQuery(query: string) {
  return PhotoListQuery.parse(queryFields(query));
}

/**
 * What a library action applies to (roadmap 8.13): versions by id, or every version the
 * library's filters match (its query string), but those unticked by hand since. Resolved
 * on the server in the same query as the action, so the browser never lists them all.
 */
export const Target = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(5000) }),
  z.object({
    filter: z.string().max(20_000),
    except: z.array(z.uuid()).max(5000).default([]),
    keep: Kept.optional(),
  }),
]);
export type Target = z.infer<typeof Target>;
/** The web app's `Target` (`@rawtisserie/api`) must be what this accepts: a compile-time check. */
export type Fits<Sent extends Accepted, Accepted> = Sent;
type _SentTarget = Fits<ApiTarget, z.input<typeof Target>>;

/**
 * The target's versions among the owner's outside the trash: a condition over
 * `versions v JOIN photos p` (`VERSIONS_FROM`).
 */
export async function targetClause(ownerId: string, target: Target): Promise<SQLQuery> {
  if ('ids' in target)
    return sql`p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND v.id = ANY(${target.ids}::uuid[])`;
  return sql`${await listClause(ownerId, parseLibraryQuery(target.filter), target.keep)} AND v.id <> ALL(${target.except}::uuid[])`;
}

/** The filters of a library query string, checked: only the filters' keys, in a stable order. */
export function normalizeFilterQuery(query: string): string {
  const params = new URLSearchParams(query);
  const kept = new URLSearchParams();
  for (const key of Object.keys(PhotoFilters.shape)) for (const v of params.getAll(key)) if (v) kept.append(key, v);
  const fields: Record<string, string[]> = {};
  for (const key of new Set(kept.keys())) fields[key] = kept.getAll(key);
  const parsed = PhotoFilters.safeParse(
    Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.length > 1 ? v : v[0]])),
  );
  if (!parsed.success) throw badRequest('These filters can’t be read');
  return kept.toString();
}
