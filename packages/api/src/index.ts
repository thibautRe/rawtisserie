import type { EditParams, ExportSettings, FocusMap, PhotoMetadata, SensorMapping } from '@rawtisserie/pipeline';

export { photoExportInfo, photoFilenameFields, uniqueName, type ExportInfo } from './exportInfo.ts';

export interface User {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
}

/** How the instance signs people in, and what signed-out visitors see (`GET /api/auth/config`). */
export interface AuthConfig {
  /** Sign-up without an invitation (`ALLOW_SIGNUP`). */
  allowSignup: boolean;
  /** Signed out, `/` shows the landing page rather than the sign-in page (`LANDING_PAGE`). */
  landingPage: boolean;
}

/** A user's original files against their quota, in bytes (`quota` null: unlimited). */
export interface StorageUsage {
  /** Everything stored, the trash included. */
  used: number;
  /** Of `used`, the originals whose versions are all in the trash. */
  trash: number;
  quota: number | null;
}

/** A user as the admin page lists them. */
export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  isAdmin: boolean;
  storageQuota: number | null;
  storageUsed: number;
  photos: number;
  /** Label of the invitation the account was created with. */
  invitation: string | null;
}

/** The instance at a glance (admin overview); "recent" is the last 30 days. */
export interface AdminStats {
  users: { total: number; admins: number; recent: number; invited: number };
  /** `versions`: in libraries; `trashed`: in the trash. */
  photos: { total: number; recent: number; versions: number; trashed: number };
  /** `used` includes `trash`: originals whose versions are all in the trash. */
  storage: { used: number; trash: number; allocated: number; unlimitedUsers: number };
  /**
   * Raw denoise kept on the server (roadmap 3.12), outside the quotas: `bytes` in
   * `photos` files, `stale` of them unread for over 30 days (swept after `sweptAfterDays`).
   */
  denoised: { bytes: number; photos: number; stale: number; sweptAfterDays: number };
  renders: {
    /** Every version waiting to render, `background` included. */
    pending: number;
    /** Of those, re-renders a migration queued (a look change): rendered when nothing else waits. */
    background: number;
    failed: number;
    /** How long the oldest waiting render has waited (0: none waiting). */
    oldestWaitMs: number;
    /** The last 24 hours: peak of pending renders, longest wait before a render started… */
    day: {
      peakPending: number;
      peakAt: string | null;
      maxWaitMs: number;
      renders: number;
      failures: number;
      averageMs: number | null;
    };
    week: { peakPending: number; maxWaitMs: number };
  };
  invitations: { active: number };
  instance: { storage: string; signup: 'open' | 'invitation'; defaultStorageQuota: number | null };
}

export type InvitationStatus = 'active' | 'used' | 'expired' | 'revoked';

export interface Invitation {
  id: string;
  code: string;
  label: string | null;
  maxUses: number;
  uses: number;
  storageQuota: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  status: InvitationStatus;
}

export type Flag = 'picked' | 'rejected';
export const COLOR_LABELS = ['red', 'yellow', 'green', 'blue', 'purple'] as const;

/** The flags a filter shows (any combination; none: all). */
export const FLAG_FILTERS = ['picked', 'rejected', 'unflagged'] as const;

/**
 * The library's sorts: the web's sort menu, the server's order (`SORTS` in
 * `photos/query.ts`, one for each) and agents' `search_photos` all read this list.
 */
export const LIBRARY_SORTS = [
  {
    value: 'relevance',
    label: 'Best match',
    description:
      'The default. With a search: photos with its text first, then those its description fits best (then newest); without one, newest first',
  },
  {
    value: 'capturedDesc',
    label: 'Newest first',
    description: 'Most recently captured first (the order without a search by default)',
  },
  { value: 'capturedAsc', label: 'Oldest first', description: 'Earliest captured first' },
  { value: 'importedDesc', label: 'Recently imported', description: 'Most recently imported first' },
  {
    value: 'editedDesc',
    label: 'Recently edited',
    description: 'Most recently edited first, unedited ones after them',
  },
  { value: 'ratingDesc', label: 'Highest rated', description: 'Highest rating first, then newest captured' },
  { value: 'filename', label: 'Filename', description: 'By file name' },
  {
    value: 'random',
    label: 'Random',
    description: 'Shuffled, the same way for the same seed (seed: any word; the library picks a new one to reshuffle)',
  },
] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number]['value'];
export type ColorLabel = (typeof COLOR_LABELS)[number];

/**
 * A library item: one version of a photo (darktable's "duplicate"). `id` is the
 * version id; the file and its metadata belong to the photo and are shared by its versions.
 */
/** A version in the trash. */
/**
 * What moved a version to the trash: the app, an agent (by its connection's name), or
 * another instance it's kept in step with (by its address, roadmap 8.24).
 */
export type TrashSource =
  { via: 'app' } | { via: 'agent'; name: string | null } | { via: 'instance'; name: string | null };

export interface TrashItem extends Photo {
  trashedAt: string;
  /** Unknown (null) for what was trashed before it was recorded. */
  trashedBy: TrashSource | null;
  /** When it will be deleted for good. */
  deleteAt: string;
  /** None of the photo's versions is left in the library: deleting this one may delete the original. */
  photoInTrash: boolean;
}

export interface TrashPage {
  versions: TrashItem[];
  /** How many match the filters (tag, collection). */
  total: number;
  /** How many are in the trash, whatever the filters. */
  everything: number;
  /** The storage emptying the trash would free. */
  bytes: number;
  /** How long things stay in the trash. */
  days: number;
}

export interface Photo {
  id: string;
  photoId: string;
  /** The photo's collection (roadmap 8.14), if it's in one. */
  collectionId: string | null;
  /** Name of a duplicate; null for an unnamed version. */
  versionName: string | null;
  /** 1-based position among the photo's versions. */
  versionIndex: number;
  /** How many versions the photo has (a stack badge shows when there is more than one). */
  versionCount: number;
  filename: string;
  fileSize: number;
  /** The original's SHA-256: what a multiple exposure refers to it by. */
  sha256: string;
  cameraMake: string | null;
  cameraModel: string | null;
  lens: string | null;
  iso: number | null;
  exposureTime: number | null;
  fNumber: number | null;
  focalLength: number | null;
  exposureBias: number | null;
  capturedAt: string | null;
  width: number | null;
  height: number | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  artist: string | null;
  copyright: string | null;
  title: string | null;
  description: string | null;
  rating: number;
  flag: Flag | null;
  colorLabel: ColorLabel | null;
  tags: string[];
  edited: boolean;
  renderStatus: 'pending' | 'ready' | 'failed';
  renderError: string | null;
  thumbUrl: string | null;
  previewUrl: string | null;
  originalUrl: string;
  /**
   * Its fast copy (roadmap 10.4, "Fast mode"): a few MB the developer opens instead of
   * the original on phones and slow connections. Null for an image (it has none); a RAW
   * file without one (X-Trans, a small file) answers 404 there.
   */
  fastUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HistoryEntry {
  seq: number;
  label: string;
  createdAt: string;
  /** The full recipe after this change. */
  recipe: EditParams;
}

/** One of the versions of a photo, for the version switcher. */
export interface VersionSummary {
  id: string;
  name: string | null;
  index: number;
  edited: boolean;
  thumbUrl: string | null;
  rating: number;
  flag: Flag | null;
  colorLabel: ColorLabel | null;
}

export interface PhotoDetail extends Photo {
  exif: PhotoMetadata | null;
  /** The recipe at `historyEnd`, or null for the original. */
  editParams: EditParams | null;
  /** History entries 1…historyEnd are applied; 0 means no edits. */
  historyEnd: number;
  /** Bumped on every history change (optimistic concurrency). */
  revision: number;
  history: HistoryEntry[];
  /** Edits from another application it was imported with (a darktable sidecar), or null. */
  importedEdits: string | null;
  /** All versions of the photo, in order (this one included). */
  versions: VersionSummary[];
}

export type PhotoPatch = Partial<
  Pick<
    Photo,
    | 'versionName'
    | 'title'
    | 'description'
    | 'rating'
    | 'flag'
    | 'colorLabel'
    | 'tags'
    | 'cameraMake'
    | 'cameraModel'
    | 'lens'
    | 'iso'
    | 'exposureTime'
    | 'fNumber'
    | 'focalLength'
    | 'exposureBias'
    | 'capturedAt'
    | 'gpsLatitude'
    | 'gpsLongitude'
    | 'artist'
    | 'copyright'
  >
>;

/** Curation set on versions, many at once or one by one (`CurateEntry`). */
export interface CurationPatch {
  rating?: number;
  flag?: Flag | null;
  colorLabel?: ColorLabel | null;
  addTags?: string[];
  removeTags?: string[];
}

/**
 * `POST /api/versions/bulk`'s change: curation, and corrections of the photos' metadata
 * that hold for a whole shoot (each photo's, so every version of it); null clears one.
 */
export type BulkPatch = CurationPatch &
  Partial<
    Pick<
      Photo,
      | 'cameraMake'
      | 'cameraModel'
      | 'lens'
      | 'focalLength'
      | 'fNumber'
      | 'gpsLatitude'
      | 'gpsLongitude'
      | 'artist'
      | 'copyright'
    >
  >;

/**
 * Which version an entry of `POST /api/versions/batch` changes: by id, or by its file's
 * name (with or without the extension, case ignored), with its capture time when the name
 * repeats (a date, `2024-07-09`, or a date-time, to the second; as `capturedAt` gives it).
 */
export type CurateTarget = { id: string } | { file: string; captured?: string };

/** One entry of `POST /api/versions/batch`: a change to one version. */
export interface CurateEntry extends CurationPatch {
  target: CurateTarget;
}

/** `POST /api/versions/batch`: a change per version, in order, all or nothing. */
export interface CurateBatch {
  entries: CurateEntry[];
  /** Answer what it would change, and keep nothing. */
  dryRun?: boolean;
}

/** A version an entry's file name may mean. */
export interface CurateCandidate {
  id: string;
  filename: string;
  capturedAt: string | null;
  /** The version's name, when it has one. */
  versionName: string | null;
}

/** What an entry changed (or would): each field before and after, and the tags it added and removed. */
export interface CurateChanges {
  rating?: [number, number];
  flag?: [Flag | null, Flag | null];
  colorLabel?: [ColorLabel | null, ColorLabel | null];
  addedTags?: string[];
  removedTags?: string[];
}

/** An entry that changed its version (or would), or couldn't be done. */
export interface CurateEntryResult {
  /** Its place in `entries`, from 0. */
  index: number;
  /** The version it found. */
  id?: string;
  filename?: string;
  changes?: CurateChanges;
  /** Why it can't be done: then nothing of the batch is kept. */
  problem?: string;
  /** For a file name that names several versions, or none: those it may mean. */
  candidates?: CurateCandidate[];
}

export interface CurateBatchResult {
  dryRun: boolean;
  /** Kept: not a dry run, and no entry had a problem. */
  applied: boolean;
  /** Entries that changed their version (or would). */
  changed: number;
  /** Entries whose version was already as asked. */
  unchanged: number;
  /** The entries that changed something, and those with a problem; unchanged ones are only counted. */
  entries: CurateEntryResult[];
}

/** One change of `POST /api/tags/batch`: a tag (with those under it) renamed, merged into another, or deleted. */
/** `redirect`: leave one behind (roadmap 8.19), so tags arriving later by the old name follow (deleted: are dropped). */
export type TagOperation =
  | { op: 'rename'; from: string; to: string; redirect?: boolean }
  | { op: 'merge'; from: string; to: string; redirect?: boolean }
  | { op: 'delete'; from: string; redirect?: boolean };

/**
 * A tag redirect (roadmap 8.19): tags arriving from elsewhere (an import's files, another
 * instance) as `from`, or under it, arrive as `to` (`Lieux|Paris` → `Places|Paris` for
 * `Lieux` → `Places`), or are dropped (`to` null).
 */
export interface TagRedirectInput {
  from: string;
  to: string | null;
}
export interface TagRedirectDto extends TagRedirectInput {
  createdAt: string;
}

/** What one operation of a batch did (or would do), after those before it. */
export type TagOperationResult = TagOperation & {
  /** Versions it changes in the library… */
  photos: number;
  /** …and in the trash. */
  trashedPhotos: number;
  /** Why it can't be done: then nothing of the batch is. */
  conflict?: string;
};

/** `POST /api/tags/batch`'s answer: applied only if no operation has a conflict and it wasn't a dry run. */
export interface TagBatchResult {
  operations: TagOperationResult[];
  dryRun: boolean;
  applied: boolean;
}

export interface FacetValue<T = string> {
  value: T;
  count: number;
}

/** An import the library lists (newest first), with its versions under the other filters. */
export interface ImportFacet {
  value: string;
  count: number;
  importedAt: string;
  /** The instance it was sent from, or null for an upload. */
  source: string | null;
  /** The agent that imported it (through the MCP server), by its connection's name. */
  agent: string | null;
}

export interface Facets {
  imports: ImportFacet[];
  /** Each collection's own photos (not those under it) under the other filters; null for none. */
  collections: FacetValue<string | null>[];
  cameras: FacetValue[];
  lenses: FacetValue[];
  /** File formats (`fileFormat`), under the other filters. */
  formats: FacetValue[];
  tags: FacetValue[];
  ratings: FacetValue<number>[];
  ranges: {
    total: number;
    capturedFrom: string | null;
    capturedTo: string | null;
    isoMin: number | null;
    isoMax: number | null;
    focalMin: number | null;
    focalMax: number | null;
    apertureMin: number | null;
    apertureMax: number | null;
    /** Versions without any tag. */
    untagged: number;
    /** The photos' original files, in bytes: each once, however many of its versions match. */
    bytes: number;
  };
}

/**
 * The file format filter: formats as `fileFormat` names them, or one of these groups,
 * which take every format in them (`format=raw`, `format=ARW&format=NEF`).
 */
export const FORMAT_GROUPS = { raw: 'RAW', image: 'Image' } as const;
export type FormatGroup = keyof typeof FORMAT_GROUPS;

/** The formats of images that aren't RAW files (roadmap 8.11); every other format is a RAW one. */
export const IMAGE_FORMATS: readonly string[] = ['JPEG', 'PNG', 'TIFF', 'WebP'];

/**
 * A file's format, from its name: its extension in capitals, one name for each spelling
 * of the image formats (`.jpg` and `.jpeg` are JPEG). The server's `FILE_FORMAT` (SQL)
 * says the same.
 */
export function fileFormat(filename: string): string {
  const ext = /\.([^.]*)$/.exec(filename)?.[1]?.toLowerCase() ?? '';
  return FORMAT_SPELLINGS[ext] ?? ext.toUpperCase();
}

/** The image formats' extensions (and the name of each), for `fileFormat`. */
export const FORMAT_SPELLINGS: Readonly<Record<string, string>> = {
  jpg: 'JPEG',
  jpeg: 'JPEG',
  png: 'PNG',
  tif: 'TIFF',
  tiff: 'TIFF',
  webp: 'WebP',
};

/** Which group a format (`fileFormat`) is in. */
export const formatGroup = (format: string): FormatGroup => (IMAGE_FORMATS.includes(format) ? 'image' : 'raw');

/**
 * The most versions the `id` filter takes ("Show only these", a set of photos kept in
 * the library's address): each is ~40 characters of it, and of the API's requests.
 */
export const MAX_FILTER_IDS = 200;

/** Saved library filters (a filter preset). */
export interface FilterPreset {
  id: string;
  name: string;
  /** The filters, as the library's query string (no sort). */
  query: string;
}

/**
 * What an access token allows: `transfer`, another instance sending photos here, and
 * `pull`, another instance reading the whole library to take it (roadmap 8.24); the
 * others, an agent through `/mcp` (roadmap 8.17): `read` the library and see photos,
 * `curate` (ratings, flags, labels, tags, collections), `edit` recipes, and `delete`
 * (to the trash and back, tags deleted and merged). Agents' scopes go with `read`.
 */
export const TOKEN_SCOPES = ['transfer', 'pull', 'read', 'curate', 'edit', 'delete'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
/** The scopes for another instance: sending here, pulling from here, or both. */
export const INSTANCE_SCOPES = ['transfer', 'pull'] as const satisfies readonly TokenScope[];
export type InstanceScope = (typeof INSTANCE_SCOPES)[number];
/** The scopes for an agent (`/mcp`). */
export const AGENT_SCOPES = ['read', 'curate', 'edit', 'delete'] as const satisfies readonly TokenScope[];

/** A token made here: for another instance to send photos to this one, or for an agent. */
export interface AccessToken {
  id: string;
  name: string;
  scopes: TokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
  /** Only when just made: shown once. */
  token?: string;
  /** For a connection an application made by signing in (OAuth), its name. */
  client?: string;
}

/**
 * `PATCH /api/access-tokens/:id`: an agent's token renamed, or given other scopes (agent
 * scopes, `read` among them). A token for another instance stays one.
 */
export interface AccessTokenPatch {
  name?: string;
  scopes?: TokenScope[];
}

// ── Signing in an application (roadmap 8.17 phase 2: OAuth for MCP clients) ──

/** The authorization request's parameters, as the application sent them to `/oauth/authorize`. */
export type OAuthParams = Record<string, string>;

/** What `GET /api/oauth/authorize` says of a request: what to ask the user, or where to send them. */
export type OAuthRequestInfo =
  | {
      kind: 'ask';
      /** The application's name for itself (anyone can register any name). */
      client: string;
      /** Known by a metadata document at this host (`claude.ai`), or registered by itself. */
      clientHost: string | null;
      /** Where it sends the user back: a host, or this computer (a program running on it). */
      redirectHost: string;
      loopback: boolean;
      /** The scopes it asked for (`read` always among them). */
      requested: TokenScope[];
    }
  /** Back to the application, with an error it reads. */
  | { kind: 'redirect'; to: string }
  /** Nowhere to send the user back safely: shown here. */
  | { kind: 'error'; message: string };

/** `POST /api/oauth/authorize`'s body: the user's answer. */
export interface OAuthDecision {
  params: OAuthParams;
  approve: boolean;
  scopes: TokenScope[];
  /** What the connection is called in the settings and the history labels. */
  name: string;
}

/**
 * What else follows each transfer to a connected instance (roadmap 8.24): module presets
 * and styles, LUTs, tags (kept without photos, shortcuts, redirects), saved searches.
 */
export const SYNC_KINDS = ['presets', 'luts', 'tags', 'searches', 'trash'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

/** Another instance connected here, to send photos to. */
export interface RemoteInstance {
  id: string;
  url: string;
  /** The account its token is for. */
  account: string;
  createdAt: string;
  /** What follows each transfer there, besides the photos (`trash`: photos moved to the trash, and back). */
  sync: SyncKind[];
  /** What its token there allows: sending there, pulling from there. */
  can: InstanceScope[];
  /** Kept in step: pulled from and sent to on a timer (roadmap 8.24). */
  link: boolean;
  /** When it was last in step. */
  linkedAt: string | null;
}

/**
 * Editing a connected instance: its new address (it moved), a new token from there, or
 * both (it must still be the same instance, so what was sent there stays known); or what
 * follows each transfer there.
 */
export interface InstancePatch {
  url?: string;
  token?: string;
  sync?: SyncKind[];
  link?: boolean;
}

/** Sending versions (or everything) to another instance, run by the server. */
export interface Transfer {
  id: string;
  url: string;
  everything: boolean;
  /** Sending there, or pulling from there. */
  direction: 'send' | 'pull';
  /** Started by a link (on a timer), not by the user. */
  viaLink: boolean;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  /** Why it stopped as a whole. */
  error: string | null;
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
  waiting: number;
  /** Settings sent or pulled (presets, LUTs, tags, saved searches), removals included. */
  extrasSent: number;
  failures: { versionId: string; filename: string; error: string | null }[];
  createdAt: string;
  /** When it stopped (done, failed or cancelled). */
  finishedAt: string | null;
}

/**
 * What a library action applies to (roadmap 8.13): versions by id, or every version the
 * library's filters match (its query string), but those unticked since. The server
 * resolves a filter itself.
 */
export type Target = { ids: string[] } | { filter: string; except: string[]; keep?: string[] };

/**
 * `POST /api/versions/merge` (roadmap 8.20): non-RAW images (a camera's JPEGs) merged into
 * the RAW files of the same captures, then trashed. Given as `pairs`, or found for the
 * versions `find` targets (a RAW of the same camera captured within a second; the file
 * names, a date prefix ignored, tell apart several). All or nothing: a refused pair stops
 * it; sources without a counterpart are left alone (`unpaired`).
 */
export interface MergeRequest {
  pairs?: { source: string; target: string }[];
  find?: Target;
  /** Tags not to carry over, each with those under it (a workflow tag: `workflows`). */
  leaveTags?: string[];
  dryRun?: boolean;
}

/** A version of a merge, as it's told. */
export interface MergeSide {
  id: string;
  filename: string;
}

/** What a merge changes on its target (only what differs). */
export interface MergeChanges {
  addTags?: string[];
  rating?: number;
  colorLabel?: string;
  flag?: string;
  title?: string;
  description?: string;
  /** The source's collection (an id), which the target's photo moves to. */
  collectionId?: string;
}

export interface MergedPair {
  source: MergeSide;
  target: MergeSide;
  changes: MergeChanges;
  /** The source had edits: they're a JPEG's and don't carry over. */
  sourceEdited: boolean;
}

export interface MergeResult {
  dryRun: boolean;
  /** Merged (the sources trashed), or not: a dry run, or a pair refused. */
  applied: boolean;
  pairs: MergedPair[];
  /** Pairs that can't be merged, and why: any stops the merge. */
  refused: { source: MergeSide; target?: MergeSide; reason: string }[];
  /** Sources `find` found no single counterpart for: left as they are. */
  unpaired: { source: MergeSide; reason: string; candidates?: MergeSide[] }[];
}

/**
 * Where a version is in the library's list (`GET /api/versions/position`, the filters and
 * sort with `version`): its index, or null when the filters don't list it. A link to a
 * photo (`?selected=`) scrolls the grid there.
 */
export interface VersionPosition {
  index: number | null;
}

/** A page of the library (`GET /api/versions`, or `POST /api/versions/list` with `keep`). */
export interface VersionPage {
  versions: Photo[];
  /** How many the filters match, with the versions kept. */
  total: number;
  /** How many of the versions kept don't match the filters any more (with `keep` only). */
  outside?: number;
}

/**
 * `POST /api/versions/list`: a page of the library (`query`, as `/api/versions` takes it),
 * listing too the versions changed since its filters were applied (`keep`), as the loupe
 * does, until they're applied again.
 */
export interface VersionListRequest {
  query: string;
  keep: string[];
}

/** What `GET /api/versions/:id/zoom` gives: level 0 is 100 %, each next one half of it. */
export interface ZoomInfo {
  /** The recipe's revision, which tiles are cached under. */
  key: string;
  tileSize: number;
  levels: { width: number; height: number }[];
  /**
   * Where the photo is in focus (roadmap 8.9), in the sensor frame, and how this
   * version's frame (level 0) maps onto it; null if it can't be told.
   */
  focus: { map: FocusMap; mapping: SensorMapping } | null;
}

/** What `GET /api/versions/:id/focus` gives: where the photo is in focus, in the sensor frame (null: it can't be told). */
export interface VersionFocus {
  map: FocusMap | null;
}

// ── Inspecting a version (roadmap 8.17: what agents see of a photo to mask it) ──

/** What `GET /api/versions/:id/frame` gives: the current recipe's frame and how it maps onto the sensor. */
export interface VersionFrame {
  /** The history revision it was read at. */
  revision: number;
  /** The output frame at full size (oriented, straightened, cropped), in pixels. */
  width: number;
  height: number;
  mapping: SensorMapping;
}

/** What the mask overlay shows (as `MaskView` in the developer), of instance `instance`. */
export interface InspectOverlay {
  instance: string;
  part: 'mask' | 'luminance' | 'saturation' | 'hue' | 'red' | 'green' | 'blue' | 'depth' | 'sky';
  /** The values the part measures on the module's input (depth: the photo's), rather than where it applies. */
  values: boolean;
}

/** `POST /api/versions/:id/view`'s body: a render of the current recipe, as JPEG. */
export interface InspectViewRequest {
  /** Long side of the image, in pixels. */
  size: number;
  /** Only this part of the frame, `[x0, y0, x1, y1]` in fractions of it (rendered up to 100 %). */
  region?: [number, number, number, number];
  overlay?: InspectOverlay;
  /** The focus map over it, as the loupe shows it: sharp edges tinted green. */
  focus?: boolean;
  /** The recipe of this history step rather than the current one (0: the original). */
  step?: number;
}

/** An area of the frame, in fractions of its width (x) and height (y). */
export type MaskMeasureArea = { name?: string } & (
  | { rect: [number, number, number, number] }
  /** `size`: the ellipse's width and height in fractions of the frame's; `rotation`: degrees, clockwise. */
  | { ellipse: { center: [number, number]; size: [number, number]; rotation?: number } }
  | { polygon: [number, number][] }
);

/** `POST /api/versions/:id/measure`'s body. */
export interface MaskMeasureRequest {
  /** A module instance of a maskable kind: measured on its input. */
  instance: string;
  /** None: the whole frame. */
  areas: MaskMeasureArea[];
}

export interface MeasureStats {
  p5: number;
  p25: number;
  median: number;
  p75: number;
  p95: number;
}

/** What a mask's ranges measure in an area, in their units (`Mask` in `params.ts`). */
export interface MaskAreaMeasures {
  name?: string;
  pixels: number;
  /** EV relative to middle grey. */
  luminance: MeasureStats | null;
  saturation: MeasureStats | null;
  /** Degrees, around the circle (p5 may be above p95: the range wraps through 0°). */
  hue: MeasureStats | null;
  /** The share of the area saturated enough to have a hue. */
  saturatedShare: number;
  /** EV relative to middle grey, per channel of the working space. */
  red: MeasureStats | null;
  green: MeasureStats | null;
  blue: MeasureStats | null;
  /** The instance's mask there, if it has one: its mean, and the share at 0.5 or more. */
  mask?: { mean: number; covered: number };
}

/** How sharp an area of a photo is (its focus map, roadmap 8.9), for agents culling (8.17). */
export interface AreaSharpness {
  name?: string;
  /** How many edges were measured in it (cells of 2 sensor pixels): few, and the rest says little. */
  edges: number;
  /** The share of its edges in focus (σ ≤ 1 sensor pixel). */
  inFocus: number | null;
  /** The blur (σ, sensor pixels) of its edges: the 25th percentile and the median. */
  p25: number | null;
  median: number | null;
  /** Where its sharpest edges are (the centre of its sharpest tenth), in fractions of the frame. */
  sharpestAt: [number, number] | null;
}

/** What `POST /api/versions/:id/sharpness` gives: by area, the whole frame if none. */
export interface VersionSharpness {
  revision: number;
  areas: AreaSharpness[];
}

/** The final image in an area (the 8-bit render, as displayed): its tones and what's clipped. */
export interface OutputAreaMeasures {
  name?: string;
  /** Lightness of the pixels (luma of the encoded sRGB), 0 (black) … 100 (white): percentiles. */
  luma: MeasureStats;
  /** The share of pixels with a channel at white (clipped highlights) and with all at black (crushed shadows). */
  clipped: number;
  crushed: number;
  /** The share of pixels in each tenth of the luma range, darkest first. */
  histogram: number[];
}

/** What `POST /api/versions/:id/output` gives. */
export interface OutputMeasures {
  revision: number;
  areas: OutputAreaMeasures[];
}

/** What `POST /api/versions/:id/measure` gives. */
export interface MaskMeasures {
  revision: number;
  areas: MaskAreaMeasures[];
}

// ── Sharing between accounts (roadmap 8.18) ─────────────────────────────────

/**
 * What a share's audience may do: `view` the photos (as the owner's current recipes
 * render them) and open them in the developer, saving nothing. Adopting and editing are
 * later phases.
 */
export type ShareRole = 'view';

/** Who a share is for: an account of this instance, or a link anyone with it can open. */
export interface ShareMember {
  id: string;
  kind: 'account' | 'link';
  /** The account's (`kind: 'account'`). */
  displayName: string | null;
  email: string | null;
  /** A link's name, for its owner. */
  label: string | null;
  /** When a link stops working (null: never). */
  expiresAt: string | null;
  /** When the account first opened the share. */
  acceptedAt: string | null;
  /** When it was last opened through this member. */
  lastSeenAt: string | null;
  createdAt: string;
}

/** A share, as its owner manages it. */
export interface Share {
  id: string;
  name: string;
  /** The filters it was made from, as the library's query string: what it shows, live. */
  query: string;
  role: ShareRole;
  /** Viewers may download the originals, and so open photos in the developer. */
  allowOriginals: boolean;
  /** Viewers see the photos' tags, rating, flag, colour label and collection, and filter by them. */
  showMetadata: boolean;
  /** The versions it shows now. */
  photos: number;
  members: ShareMember[];
  createdAt: string;
}

/** `GET /api/versions/:id/shares`: one of the owner's shares that shows the version now. */
export interface VersionShare {
  id: string;
  name: string;
  /** Who it's for: accounts of this instance, and links. */
  accounts: number;
  links: number;
}

/** `POST /api/shares`: a share of a selection (ids, or what the filters match). */
export interface NewShare {
  name: string;
  target: Target;
  allowOriginals?: boolean;
  showMetadata?: boolean;
}

/** `DELETE /api/account`: the account and everything in it, confirmed by its password. */
export interface AccountDeletion {
  password: string;
}

export interface SharePatch {
  name?: string;
  allowOriginals?: boolean;
  showMetadata?: boolean;
  /** New filters, as the library's query string (its sort is left out): what the share shows from then on. */
  query?: string;
}

/** `POST /api/shares/:id/links`. */
export interface NewShareLink {
  label?: string | null;
  /** ISO date-time; null or absent: it never expires. */
  expiresAt?: string | null;
}

/** `PATCH /api/shares/:id/members/:memberId`: a link's new name (null: none). */
export interface ShareLinkPatch {
  label: string | null;
}

/** A new link and its token, shown once: the link is `/shared/<token>`. */
export interface ShareLinkCreated {
  member: ShareMember;
  token: string;
}

/** A share as one of its audience opens it (`GET /api/shared/:key`). */
export interface SharedLibrary {
  id: string;
  name: string;
  ownerName: string;
  role: ShareRole;
  allowOriginals: boolean;
  /** Its photos' tags, rating, flag, colour label and collection show (`Share.showMetadata`). */
  showMetadata: boolean;
  /** The signed-in user is its owner (looking at it as viewers see it). */
  own: boolean;
}

/** A share another account made for the signed-in user (`GET /api/shared`). */
export interface SharedWithMe {
  id: string;
  name: string;
  ownerName: string;
  role: ShareRole;
  photos: number;
  acceptedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

// ── Exports rendered on the server (roadmap M6) ────────────────────────────

/** Photos one server export takes at most. */
/**
 * The format of fast copies (roadmap 10.4, `fast.rs`'s `MAGIC`): in their storage keys and
 * addresses (`?format=`), so copies of another format are made again rather than read.
 */
export const FAST_FORMAT = 1;

export const MAX_SERVER_EXPORT = 50;
/** How long a server export's files are kept, from when it was made. */
export const SERVER_EXPORT_HOURS = 24;

/** `POST /api/exports`: the versions to export, and how. */
export interface ServerExportRequest {
  target: Target;
  settings: ExportSettings;
}

/** A file of a server export. */
export interface ServerExportFile {
  position: number;
  /** Null once the version was deleted for good. */
  versionId: string | null;
  name: string;
  status: 'waiting' | 'done' | 'failed';
  error: string | null;
  /** In bytes, once it's made. */
  size: number | null;
}

export interface ServerExport {
  id: string;
  status: 'running' | 'done' | 'cancelled';
  settings: ExportSettings;
  files: ServerExportFile[];
  /** The agent that asked for it, by its connection's name. */
  agentName: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** When its files are deleted. */
  expiresAt: string;
}

/**
 * A server export just made, and an address for its files that authorises by itself
 * (`<link>/<position>`), told only now.
 */
export interface ServerExportCreated {
  export: ServerExport;
  link: string;
}
