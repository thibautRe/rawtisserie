/**
 * Settings that follow each transfer (roadmap 8.24, phase 2): before its versions, a
 * transfer sends the user's presets and styles, LUTs, tags kept without photos (and
 * shortcuts), tag redirects and saved searches that changed since the last one to that
 * instance, and the removal of those sent before and gone since. Each connection says
 * which kinds it takes (`remote_instances.sync`). What was sent is remembered per
 * connection (`sent_settings`, by a fingerprint), so an unchanged one isn't sent again.
 * Copies (of presets, of searches) carry where they come from (`home`): sent back there,
 * they update, or remove, the original. Pulling (phase 3) reads the same items from the
 * other side (`/api/transfer/pull/settings`) and takes them here the same way
 * (`takeSettings`, remembered in `pulled_settings`).
 */
import { createHash } from 'node:crypto';
import { SYNC_KINDS, type SyncKind } from '@rawtisserie/api';
import { isBuiltinLut } from '@rawtisserie/pipeline';
import { db, sql } from '../db.ts';
import { collectionPath } from '../photos/collections.ts';
import type { PulledSetting, Removals, SentPreset, SentRedirect, SentSearch, SentTag } from './protocol.ts';
import { type Remote, RemoteError, remoteError, remoteFetch } from './remote.ts';

export { SYNC_KINDS };

/** A setting as remembered per connection. */
type SettingKind = PulledSetting['kind'];
/** What each kind of a connection's `sync` covers. */
const COVERS: Record<SyncKind, SettingKind[]> = {
  luts: ['lut'],
  presets: ['preset'],
  tags: ['redirect', 'tag'],
  searches: ['search'],
  trash: [],
};
/** The order they're taken in: LUTs before what may use them, redirects before tags (they rename them). */
const ORDER: SettingKind[] = ['lut', 'preset', 'redirect', 'tag', 'search'];

type Home = PulledSetting['home'];
const STEP_TABLES = { sent: sql.ident('sent_settings'), pulled: sql.ident('pulled_settings') };

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');
const homeOf = (r: { origin_instance: string | null; origin_preset: string | null }): Home =>
  r.origin_instance && r.origin_preset ? { instance: r.origin_instance, id: r.origin_preset } : null;

/** The setting kinds a connection's `sync` takes. */
export const kindsOf = (sync: readonly string[]) =>
  new Set(SYNC_KINDS.filter((k) => sync.includes(k)).flatMap((k) => COVERS[k]));

interface Step {
  /** `sent_settings` (sending) or `pulled_settings` (pulling). */
  table: keyof typeof STEP_TABLES;
  /** The connection (`remote_instances.id`). */
  remoteId: string;
  kinds: ReadonlySet<SettingKind>;
  /** The settings as they are on the side that has them. */
  items: PulledSetting[];
  /** Takes one to the other side. */
  deliver: (item: PulledSetting) => Promise<void>;
  /** Removes there what's gone. */
  remove: (removals: Omit<Removals, 'instance'>) => Promise<void>;
}

/** What changed since last time, delivered; what's gone, removed. Answers how many. */
async function inStep({ table, remoteId, kinds, items, deliver, remove }: Step): Promise<number> {
  const t = STEP_TABLES[table];
  const settings = items.filter((i) => kinds.has(i.kind));
  const known = (await db.query(sql`SELECT kind, key, fingerprint, home FROM ${t} WHERE remote_id = ${remoteId}`)) as {
    kind: SettingKind;
    key: string;
    fingerprint: string;
    home: Home;
  }[];
  const was = new Map(known.map((s) => [`${s.kind}\0${s.key}`, s.fingerprint]));
  let n = 0;
  for (const kind of ORDER)
    for (const s of settings.filter((x) => x.kind === kind)) {
      if (was.get(`${s.kind}\0${s.key}`) === s.fingerprint) continue;
      await deliver(s);
      n++;
      await db.query(sql`
        INSERT INTO ${t} (remote_id, kind, key, fingerprint, home)
        VALUES (${remoteId}, ${s.kind}, ${s.key}, ${s.fingerprint}, ${s.home && JSON.stringify(s.home)}::jsonb)
        ON CONFLICT (remote_id, kind, key) DO UPDATE SET fingerprint = excluded.fingerprint, home = excluded.home`);
    }

  // Taken before, gone since (of the kinds still taken: one turned off is left as it is).
  const now = new Set(settings.map((s) => `${s.kind}\0${s.key}`));
  const gone = known.filter((s) => kinds.has(s.kind) && !now.has(`${s.kind}\0${s.key}`));
  if (gone.length) {
    const of = (kind: SettingKind) => gone.filter((g) => g.kind === kind);
    await remove({
      presets: of('preset').map((g) => ({ id: g.key, home: g.home })),
      searches: of('search').map((g) => ({ id: g.key, home: g.home })),
      luts: of('lut').map((g) => g.key),
      tags: of('tag').map((g) => g.key),
      redirects: of('redirect').map((g) => g.key),
    });
    for (const g of gone)
      await db.query(sql`DELETE FROM ${t} WHERE remote_id = ${remoteId} AND kind = ${g.kind} AND key = ${g.key}`);
    n += gone.length;
  }
  return n;
}

async function put(remote: Remote, path: string, body: unknown, what: string) {
  const res = await remoteFetch(remote, path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new RemoteError(`${what}: ${await remoteError(res)}`);
}

export interface SettingsContext {
  remote: Remote;
  /** The connection (`remote_instances.id`). */
  remoteId: string;
  ownerId: string;
  origin: { instance: string; label: string };
  /** The kinds the connection takes. */
  sync: readonly string[];
  /** Sends a LUT the user has (`send.ts`), once per transfer. */
  sendLut: (lutId: string) => Promise<void>;
}

/** Send what changed since the last transfer to this connection, and what was removed. Answers how many were sent. */
export async function syncSettings(c: SettingsContext): Promise<number> {
  const kinds = kindsOf(c.sync);
  return inStep({
    table: 'sent',
    remoteId: c.remoteId,
    kinds,
    items: await settingsOf(c.ownerId, c.origin, kinds),
    deliver: (s) => (s.kind === 'lut' ? c.sendLut(s.key) : put(c.remote, s.path, s.body, `${s.kind} “${s.key}”`)),
    remove: async (removals) => {
      const res = await remoteFetch(c.remote, '/api/transfer/removals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ instance: c.origin.instance, ...removals } satisfies Removals),
      });
      if (!res.ok) throw new RemoteError(`Removals: ${await remoteError(res)}`);
    },
  });
}

/**
 * Take the other side's settings here (a pull): those changed since the last pull from
 * it, through `deliver` (this side's own `/api/transfer/…` routes), and remove what's gone.
 */
export function takeSettings(
  remoteId: string,
  sync: readonly string[],
  items: PulledSetting[],
  deliver: (item: PulledSetting) => Promise<void>,
  remove: (removals: Omit<Removals, 'instance'>) => Promise<void>,
): Promise<number> {
  return inStep({ table: 'pulled', remoteId, kinds: kindsOf(sync), items, deliver, remove });
}

/**
 * The user's settings of `kinds` (all by default), each as the request that sends it.
 * Origins name this instance (`origin`), so copies there find what they're copies of.
 */
export async function settingsOf(
  ownerId: string,
  origin: { instance: string; label: string },
  kinds: ReadonlySet<SettingKind> = new Set(ORDER),
): Promise<PulledSetting[]> {
  const out: PulledSetting[] = [];
  if (kinds.has('lut')) {
    const rows = (await db.query(sql`
      SELECT lut_id, name FROM user_luts WHERE owner_id = ${ownerId} AND hidden_at IS NULL`)) as {
      lut_id: string;
      name: string;
    }[];
    for (const r of rows)
      if (!isBuiltinLut(r.lut_id))
        out.push({
          kind: 'lut',
          key: r.lut_id,
          fingerprint: digest(r.name),
          home: null,
          path: `/api/transfer/luts?${new URLSearchParams({ name: r.name })}`,
          body: null,
        });
  }
  if (kinds.has('preset')) {
    const rows = (await db.query(sql`
      SELECT id, kind, module_kind, name, payload, origin_instance, origin_preset
      FROM presets WHERE owner_id = ${ownerId} ORDER BY created_at`)) as {
      id: string;
      kind: 'module' | 'style';
      module_kind: string | null;
      name: string;
      payload: Record<string, unknown>;
      origin_instance: string | null;
      origin_preset: string | null;
    }[];
    for (const p of rows) {
      const body: SentPreset = {
        origin: { ...origin, id: p.id },
        home: homeOf(p),
        kind: p.kind,
        moduleKind: p.module_kind,
        name: p.name,
        payload: p.payload,
      };
      out.push({
        kind: 'preset',
        key: p.id,
        fingerprint: digest([p.kind, p.module_kind, p.name, p.payload]),
        home: body.home ?? null,
        path: '/api/transfer/presets',
        body,
      });
    }
  }
  if (kinds.has('redirect')) {
    const rows = (await db.query(sql`
      SELECT from_tag, to_tag FROM tag_redirects WHERE owner_id = ${ownerId} ORDER BY created_at`)) as {
      from_tag: string;
      to_tag: string | null;
    }[];
    for (const r of rows)
      out.push({
        kind: 'redirect',
        key: r.from_tag,
        fingerprint: digest(r.to_tag),
        home: null,
        path: '/api/transfer/redirects',
        body: { from: r.from_tag, to: r.to_tag } satisfies SentRedirect,
      });
  }
  if (kinds.has('tag')) {
    const rows = (await db.query(sql`
      SELECT tag, shortcut FROM user_tags WHERE owner_id = ${ownerId} ORDER BY tag`)) as {
      tag: string;
      shortcut: SentTag['shortcut'];
    }[];
    for (const r of rows)
      out.push({
        kind: 'tag',
        key: r.tag,
        fingerprint: digest(r.shortcut),
        home: null,
        path: '/api/transfer/tags',
        body: { tag: r.tag, shortcut: r.shortcut } satisfies SentTag,
      });
  }
  if (kinds.has('search')) {
    const rows = (await db.query(sql`
      SELECT id, name, query, origin_instance, origin_preset FROM filter_presets WHERE owner_id = ${ownerId}`)) as {
      id: string;
      name: string;
      query: string;
      origin_instance: string | null;
      origin_preset: string | null;
    }[];
    for (const r of rows) {
      const collections: Record<string, string[]> = {};
      for (const id of new URLSearchParams(r.query).getAll('collection'))
        if (id !== 'none') {
          const path = await collectionPath(db, ownerId, id).catch(() => null);
          if (path?.length) collections[id] = path;
        }
      const body: SentSearch = {
        origin: { ...origin, id: r.id },
        home: homeOf(r),
        name: r.name,
        query: r.query,
        collections,
      };
      out.push({
        kind: 'search',
        key: r.id,
        fingerprint: digest([r.name, r.query, collections]),
        home: body.home ?? null,
        path: '/api/transfer/searches',
        body,
      });
    }
  }
  return out;
}
