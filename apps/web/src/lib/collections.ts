/**
 * Collections (roadmap 8.14): where photos come from, in a tree like folders. The server
 * keeps them (`apps/server/src/photos/collections.ts`): names are unique among siblings,
 * so a path of names finds one. The library filters by them (`collection`: ids, each
 * with those under it, or `none`).
 */
import { fold } from './fuzzy.ts';

/** `collection`'s value for photos in no collection. */
export const NO_COLLECTION = 'none';

/** A collection, as `/api/collections` lists them. */
export interface Collection {
  id: string;
  parentId: string | null;
  name: string;
  createdAt: string;
  /** Its own photos in the library (not those under it). */
  photos: number;
  /** Its newest photo's capture time; null if none of its photos has one (or it has none). */
  latest: string | null;
}

export interface CollectionNode extends Collection {
  children: CollectionNode[];
  /** The newest capture time of its photos and those under it, if any has one. */
  captured: string | null;
  /** Its photos and those under it. */
  total: number;
  /**
   * When it sorts: the newest capture time of its photos and those under it; for an empty
   * one, when it was made (one just made comes first); null for photos without capture
   * times only (they go after the dated ones).
   */
  newest: string | null;
  /** Listed by a search only for the way to collections under it it found (`filterCollectionTree`). */
  way?: true;
}

/** Newest first (the recent ones are the ones looked for), undated ones after, then by name. */
const byRecent = (a: CollectionNode, b: CollectionNode) =>
  (a.newest === null ? 1 : 0) - (b.newest === null ? 1 : 0) ||
  (b.newest ?? '').localeCompare(a.newest ?? '') ||
  a.name.localeCompare(b.name, undefined, { numeric: true });

/**
 * The tree of `list`, siblings newest first. `counts` (a collection's own photos, as the
 * filters' facets give them) replaces `photos` when given: totals add up what's under.
 */
export function collectionTree(list: readonly Collection[], counts?: ReadonlyMap<string, number>): CollectionNode[] {
  const nodes = new Map<string, CollectionNode>(
    list.map((c) => [
      c.id,
      {
        ...c,
        photos: counts ? (counts.get(c.id) ?? 0) : c.photos,
        children: [],
        total: 0,
        captured: null,
        newest: null,
      },
    ]),
  );
  const roots: CollectionNode[] = [];
  for (const n of nodes.values()) {
    const parent = n.parentId ? nodes.get(n.parentId) : undefined;
    (parent ? parent.children : roots).push(n);
  }
  const finish = (n: CollectionNode) => {
    for (const c of n.children) finish(c);
    n.total = n.photos + n.children.reduce((s, c) => s + c.total, 0);
    // Capture times only: a parent made at the last import mustn't pass the photos under it.
    const dated = [n.latest, ...n.children.map((c) => c.captured)].filter((d): d is string => d !== null);
    n.captured = dated.reduce<string | null>((m, d) => (m === null || d > m ? d : m), null);
    n.newest = n.captured ?? (n.total === 0 ? n.createdAt : null);
    n.children.sort(byRecent);
  };
  for (const r of roots) finish(r);
  return roots.sort(byRecent);
}

/** The collections in `nodes` by id, those under them too. */
export function collectionIndex(nodes: readonly CollectionNode[]): Map<string, CollectionNode> {
  const out = new Map<string, CollectionNode>();
  const add = (n: CollectionNode) => {
    out.set(n.id, n);
    n.children.forEach(add);
  };
  nodes.forEach(add);
  return out;
}

/** The names from the top down to collection `id`. */
export function collectionPath(byId: ReadonlyMap<string, Pick<Collection, 'parentId' | 'name'>>, id: string): string[] {
  const path: string[] = [];
  for (let c = byId.get(id); c; c = c.parentId ? byId.get(c.parentId) : undefined) path.unshift(c.name);
  return path;
}

export const displayCollection = (path: readonly string[]) => path.join(' › ');

/** Whether collection `id` is `ancestor` or under it. */
export function isWithin(byId: ReadonlyMap<string, Pick<Collection, 'parentId'>>, id: string, ancestor: string) {
  for (let c: string | null | undefined = id; c; c = byId.get(c)?.parentId) if (c === ancestor) return true;
  return false;
}

/** The collections whose name has every word of `query`, with the way to them (the others under a match left out). */
export function filterCollectionTree(nodes: readonly CollectionNode[], query: string): CollectionNode[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...nodes];
  return nodes.flatMap((n) => {
    if (words.every((w) => fold(n.name).includes(w))) return [n];
    const children = filterCollectionTree(n.children, query);
    return children.length ? [{ ...n, children, way: true as const }] : [];
  });
}

/** A name as the server keeps it: one line, trimmed. */
/**
 * Which of a level's `count` collections are shown before "Show more": `size` of them
 * and those `kept` (picked, or holding one). They're the first ones, unless one kept is
 * past them: then those around the first such, so the picked one is seen among its
 * neighbours. Positions, in order.
 */
export function shownCollections(count: number, kept: readonly number[], size: number): number[] {
  const past = kept.filter((i) => i >= size).sort((a, b) => a - b)[0];
  const start =
    past === undefined || kept.some((i) => i < size) ? 0 : Math.max(0, Math.min(past - (size >> 1), count - size));
  const shown = new Set(kept);
  for (let i = start; i < Math.min(count, start + size); i++) shown.add(i);
  return [...shown].sort((a, b) => a - b);
}

export const normalizeCollectionName = (name: string) => name.replace(/\s+/g, ' ').trim();

/**
 * Kept out of names (the server refuses it): `|` may separate a collection's levels one
 * day, as it does tags'.
 */
export const COLLECTION_SEPARATOR = '|';

/** Why `name` can't be a collection's, or null. */
export const collectionNameProblem = (name: string) =>
  name.includes(COLLECTION_SEPARATOR) ? 'A collection’s name can’t have “|”' : null;

/** A name from files (a folder's): `|` becomes `-`, as the server does. */
export const fileCollectionName = (name: string) => normalizeCollectionName(name.replaceAll(COLLECTION_SEPARATOR, '-'));
