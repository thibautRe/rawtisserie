/**
 * The library's filters as a list, each with what turns it off: the filters' badge
 * shows it (`ActiveFilters`), so a filter far down the sidebar comes off without
 * scrolling to it. Each value is an entry of its own (a tag, a camera, a flag), except
 * where several make one filter (the rating, the dates, a range, the photos chosen).
 */
import { FORMAT_GROUPS, type FormatGroup } from '@rawtisserie/api';
import { NO_COLLECTION } from '../lib/collections.ts';
import { displayTag } from '../lib/tags.ts';
import { isSortParam } from './sortParams.ts';
import { describeRating, groupOf } from './tagFilter.ts';

export interface ActiveFilter {
  /** Unique among them: its key and value. */
  id: string;
  label: string;
  /** Turns it off in `next` (the filters as they are). */
  remove: (next: URLSearchParams) => void;
}

/** The keys behind the sidebar's blocks that a "Clear" empties. */
export const SECTION_KEYS = {
  collections: ['collection'],
  label: ['rating', 'ratingMin', 'flag', 'colorLabel'],
  tags: ['tag', 'notTag', 'tagAny', 'untagged'],
} as const;

/** Whether any of `keys` is set in `params`. */
export const hasAny = (params: URLSearchParams, keys: readonly string[]) => keys.some((k) => params.has(k));

/** Every value of `keys` off. */
export const removeKeys =
  (...keys: readonly string[]) =>
  (next: URLSearchParams) => {
    for (const k of keys) next.delete(k);
  };

/** `value` of `key` off, its other values kept. */
const removeValue = (key: string, value: string) => (next: URLSearchParams) => {
  const rest = next.getAll(key).filter((v) => v !== value);
  next.delete(key);
  for (const v of rest) next.append(key, v);
};

/** A tag off, and its group's "any" with it once no tag of the group is left. */
const removeTag = (tag: string) => (next: URLSearchParams) => {
  removeValue('tag', tag)(next);
  const group = groupOf(tag);
  if (!next.getAll('tag').some((t) => groupOf(t) === group)) removeValue('tagAny', group)(next);
};

/** In the address beside the filters: a share's filters being changed (`EDIT_SHARE_PARAM`), the photo selected. */
const NOT_FILTERS = ['editShare', 'selected'];

const FLAGS: Record<string, string> = { picked: 'Picked', rejected: 'Rejected', unflagged: 'Unflagged' };
const capitalised = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** `min–max`, `≥ min` or `≤ max`. */
const range = (min: string | null, max: string | null) =>
  min && max ? `${min}–${max}` : min ? `≥ ${min}` : `≤ ${max ?? ''}`;

/** The filters `params` has, in the sidebar's order; `collectionName` names a collection by id. */
export function activeFilters(params: URLSearchParams, collectionName: (id: string) => string): ActiveFilter[] {
  const list: ActiveFilter[] = [];
  const add = (id: string, label: string, remove: ActiveFilter['remove']) => list.push({ id, label, remove });
  const handled = new Set<string>();
  const each = (key: string, label: (value: string) => string, remove = (v: string) => removeValue(key, v)) => {
    handled.add(key);
    for (const v of params.getAll(key)) add(`${key}=${v}`, label(v), remove(v));
  };
  const once = (keys: readonly string[], label: string | null) => {
    for (const k of keys) handled.add(k);
    if (label && hasAny(params, keys)) add(keys.join(), label, removeKeys(...keys));
  };

  once(['q'], params.get('q') && `“${params.get('q')}”`);
  const chosen = params.getAll('id').length;
  once(['id'], chosen ? (chosen === 1 ? '1 chosen photo' : `${chosen} chosen photos`) : null);
  each('collection', (id) => (id === NO_COLLECTION ? 'No collection' : collectionName(id)));
  once(['rating', 'ratingMin'], describeRating(params));
  each('colorLabel', (label) => `${capitalised(label)} label`);
  each('flag', (flag) => FLAGS[flag] ?? flag);
  const edited = params.get('edited');
  once(['edited'], edited === 'true' ? 'Edited' : edited === 'false' ? 'Not edited' : null);
  once(['from', 'to'], hasAny(params, ['from', 'to']) ? `Taken ${dates(params)}` : null);
  each('tag', displayTag, removeTag);
  each('notTag', (tag) => `Not ${displayTag(tag)}`);
  handled.add('tagAny');
  once(['untagged'], params.has('untagged') ? 'No tags' : null);
  const imports = params.getAll('import').length;
  once(['import'], imports ? (imports === 1 ? 'An import' : `${imports} imports`) : null);
  each('camera', (v) => v);
  each('lens', (v) => v);
  each('format', (f) => (f in FORMAT_GROUPS ? FORMAT_GROUPS[f as FormatGroup] : f));
  for (const [name, min, max] of [
    ['ISO', 'isoMin', 'isoMax'],
    ['Focal length', 'focalMin', 'focalMax'],
    ['Aperture', 'apertureMin', 'apertureMax'],
  ] as const)
    once([min, max], hasAny(params, [min, max]) ? `${name} ${range(params.get(min), params.get(max))}` : null);
  once(['severalVersions'], params.has('severalVersions') ? 'Several versions' : null);
  const stems = params.getAll('stem');
  once(['stem'], stems.length ? (stems.length === 1 ? `Named ${stems[0]}` : `${stems.length} file names`) : null);
  // Anything else the address holds (a filter added since), by its key.
  for (const key of new Set(params.keys()))
    if (!handled.has(key) && !isSortParam(key) && !NOT_FILTERS.includes(key)) add(key, key, removeKeys(key));
  return list;
}

/** The dates' filter, as the sidebar has it (`to` ends its day). */
function dates(params: URLSearchParams): string {
  const from = params.get('from')?.slice(0, 10);
  const to = params.get('to')?.slice(0, 10);
  return from && to ? `${from} – ${to}` : from ? `since ${from}` : `until ${to ?? ''}`;
}
