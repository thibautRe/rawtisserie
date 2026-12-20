/**
 * What two instances say to each other when one sends a user's versions, presets,
 * styles and LUTs to the other (`send.ts` → `receive.ts`). Both ends are this code, maybe
 * at different releases: `PROTOCOL` changes when they'd no longer understand each other.
 */
import { z } from 'zod';
import { MAX_IMPORTED_EDITS_LENGTH } from '@rawtisserie/pipeline';
import { CollectionPath } from '../photos/collections.ts';
import { Shortcut, Tag } from '../photos/tags.ts';
import { HistoryEntryInput, Sha256, VersionPatch } from '../photos/routes.ts';

/**
 * 2: recipes of edit params v9 (`exposurePush`, which an older receiver would drop).
 * 3: settings follow each transfer (roadmap 8.24: `/api/transfer/tags`, `/redirects`,
 * `/searches`, `/removals`); a sender checks for it before sending them.
 * 4: pulling (`/api/transfer/pull/…`, `pull` tokens), and `/api/transfer/trash`.
 */
export const PROTOCOL = 4;
/** The first protocol whose instances can be pulled from (`/api/transfer/pull/…`, roadmap 8.24). */
export const PULL_PROTOCOL = 4;
/** The first protocol whose receivers take settings (`SYNC_KINDS`) and removals. */
export const SETTINGS_PROTOCOL = 3;

/** `GET /api/transfer/hello`: who's there. */
export const Hello = z.object({
  protocol: z.number().int(),
  /** The instance's id (`instance` table). */
  instance: z.uuid(),
  /** The newest recipe version it can read (`EDIT_PARAMS_VERSION`). */
  editParamsVersion: z.number().int(),
  /** The account the token is for. */
  account: z.object({ displayName: z.string(), email: z.string() }),
  /** What the token allows (from `PULL_PROTOCOL`; before, `transfer` alone). */
  scopes: z.array(z.string()).optional(),
});
export type Hello = z.infer<typeof Hello>;

/** Where a copy comes from: the sending instance and its version (or preset) id. */
export const Origin = z.object({
  instance: z.uuid(),
  id: z.uuid(),
  /** How the sender calls itself, for "Sent from …" (its address). */
  label: z.string().trim().min(1).max(200),
});

/** A photo's value as files carry it (longer than an edit may make it). */
const fileText = z.string().max(5000).nullable().optional();
const fileNumber = z.number().nonnegative().nullable().optional();

/**
 * The library's edits, but with the photo's values as files carry them: a manual lens
 * records an aperture and focal length of 0, which an edit couldn't set, and the copy
 * must have them as they are.
 */
const SentPatch = VersionPatch.extend({
  cameraMake: fileText,
  cameraModel: fileText,
  lens: fileText,
  artist: fileText,
  copyright: fileText,
  iso: fileNumber,
  exposureTime: fileNumber,
  fNumber: fileNumber,
  focalLength: fileNumber,
});

/** `POST /api/transfer/versions` (the `meta` field, before the original if it's needed). */
export const SentVersion = z.object({
  origin: Origin,
  /**
   * Where the version itself comes from, when it's a copy (its own origin): sent back
   * there, it updates the version it's a copy of, not a new one; elsewhere, another copy
   * of the same version (roadmap 8.24). Optional: added after `PROTOCOL` 2 (an older
   * receiver makes a new version, as before).
   */
  home: z.object({ instance: z.uuid(), id: z.uuid() }).nullable().optional(),
  /** The transfer: the receiver shows what it brought as one import. */
  importId: z.uuid(),
  sha256: Sha256,
  filename: z.string().trim().min(1).max(500),
  /** The original's modification time when it was imported (ms since the epoch), if known. Optional: added after `PROTOCOL` 1. */
  fileModifiedAt: z.number().int().nullable().optional(),
  /**
   * The photo's collection, as a path of names (made on the receiving side if needed).
   * Optional: added after `PROTOCOL` 1 (an older receiver ignores it).
   */
  collection: CollectionPath.nullable().optional(),
  /**
   * Edits from another application it was imported with (`versions.imported_edits`).
   * Optional: added after `PROTOCOL` 1 (an older receiver ignores it, and its developer
   * then doesn't report on the import).
   */
  importedEdits: z.string().max(MAX_IMPORTED_EDITS_LENGTH).nullable().optional(),
  /** Culling, metadata and the photo's corrections, as the library edits them. */
  patch: SentPatch,
  /** The photo's extracted metadata, so the receiver doesn't extract it over the corrections. */
  exif: z.record(z.string(), z.unknown()).nullable(),
  history: z.object({ end: z.number().int().min(0), entries: z.array(HistoryEntryInput).max(5000) }),
});
export type SentVersion = z.infer<typeof SentVersion>;

/** Where a copy (of a preset, a saved search) comes from: sent back there, it updates the original. */
const Home = z.object({ instance: z.uuid(), id: z.uuid() }).nullable().optional();

/** `PUT /api/transfer/presets`: a module preset or a style. */
export const SentPreset = z.object({
  origin: Origin,
  /** Added after `PROTOCOL` 2. */
  home: Home,
  kind: z.enum(['module', 'style']),
  moduleKind: z.string().max(50).nullable(),
  name: z.string().trim().min(1).max(200),
  payload: z.record(z.string(), z.unknown()),
});
export type SentPreset = z.infer<typeof SentPreset>;

export type ReceivedStatus = 'created' | 'updated';

/** `PUT /api/transfer/tags`: a tag the user keeps without photos, or with a shortcut. */
export const SentTag = z.object({ tag: Tag, shortcut: Shortcut.nullable() });
export type SentTag = z.infer<typeof SentTag>;

/** `PUT /api/transfer/redirects`: a tag redirect (roadmap 8.19), applied there as a rename too. */
export const SentRedirect = z.object({ from: Tag, to: Tag.nullable() });
export type SentRedirect = z.infer<typeof SentRedirect>;

/**
 * `PUT /api/transfer/searches`: a saved search. Its collections are ids of the sender's,
 * so their paths come along (`collections`, by id), found or made on the receiving side.
 */
export const SentSearch = z.object({
  origin: Origin,
  home: Home,
  name: z.string().trim().min(1).max(200),
  query: z.string().max(20_000),
  collections: z.record(z.string(), CollectionPath),
});
export type SentSearch = z.infer<typeof SentSearch>;

/** What was sent to the receiving side before and is gone from the sender since. */
const Removed = z.object({ id: z.uuid(), home: Home });
/** `POST /api/transfer/removals`. */
export const Removals = z.object({
  instance: z.uuid(),
  presets: z.array(Removed).max(1000).default([]),
  searches: z.array(Removed).max(1000).default([]),
  /** LUTs (by id): hidden there, as a removed LUT is here. */
  luts: z.array(z.string().max(100)).max(1000).default([]),
  tags: z.array(Tag).max(5000).default([]),
  redirects: z.array(Tag).max(5000).default([]),
});
export type Removals = z.input<typeof Removals>;

/**
 * `GET /api/transfer/pull/versions?after=&instance=`: the source's versions changed past
 * a cursor (`versions.change_seq`), oldest change first, as it would send them. A
 * trashed one comes as `trashed` (its copy follows only if the puller says so).
 */
export interface PulledPage {
  versions: { seq: number; meta: SentVersion; trashed: boolean }[];
  /** Where the next page starts (the last change read, even of versions left out). */
  next: number;
  /** How many changes are left past this page. */
  remaining: number;
}

/**
 * `GET /api/transfer/pull/settings`: every setting the source would send, as the request
 * that sends it (`path`, `body`), a LUT by id and name (its table at
 * `/api/transfer/pull/luts/:id`). The puller takes those whose fingerprint changed and
 * removes those gone (`pulled_settings`).
 */
export interface PulledSetting {
  kind: 'preset' | 'lut' | 'redirect' | 'tag' | 'search';
  key: string;
  fingerprint: string;
  home: { instance: string; id: string } | null;
  path: string;
  body: unknown;
}

/**
 * `POST /api/transfer/trash`: copies (or the receiver's own versions they're copies of,
 * `home`) moved to the trash on the sending side, or back from it.
 */
export const SentTrash = z.object({
  instance: z.uuid(),
  versions: z.array(z.object({ id: z.uuid(), home: Home, trashed: z.boolean() })).max(1000),
});
export type SentTrash = z.infer<typeof SentTrash>;
