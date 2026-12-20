import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router';
import { isSortParam } from './sortParams.ts';

/**
 * The filters as the address has them now. React Router hands updaters the params of
 * the last render, and renders navigations in a transition: a second change soon after
 * a first (two quick clicks) would start from before the first and undo it.
 */
const latest = (prev: URLSearchParams) =>
  typeof window === 'undefined' ? new URLSearchParams(prev) : new URLSearchParams(window.location.search);

/** How many filters `params` has: the flags shown count as one, and so do the imports, ratings, collections, formats and versions shown (`id`); the sort (and its seed) and how tags combine (`tagAny`) aren't filters. */
export function countFilters(params: URLSearchParams): number {
  return [...params.keys()].filter(
    (k, i, keys) =>
      !isSortParam(k) &&
      k !== 'tagAny' &&
      (!['flag', 'import', 'rating', 'collection', 'format', 'id', 'stem'].includes(k) || keys.indexOf(k) === i),
  ).length;
}

/**
 * Changes `next` as `change` does, given how a change is made (`next` starts from the
 * filters as they are now; `push` asks for an entry of its own in the browser's history).
 */
type Update = (change: (next: URLSearchParams) => void, options?: { push?: boolean }) => void;

/**
 * Filters changed but not rendered yet: the address's change is a transition (React
 * Router's), which commits once the whole library has rendered for it. The sidebar
 * shows them at once from here (`usePendingSearch`), so a checkbox ticks when clicked;
 * the rest follows the address.
 */
class PendingFilters {
  private value: URLSearchParams | null = null;
  private listeners = new Set<() => void>();
  readonly subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  readonly get = () => this.value;
  set(value: URLSearchParams | null) {
    if (value === this.value) return;
    this.value = value;
    for (const l of this.listeners) l();
  }
}

/** The filters' operations, whatever keeps them (the address, or a component's state). */
function useSearchOps(
  params: URLSearchParams,
  update: Update,
  current: () => URLSearchParams,
  pending: PendingFilters | null = null,
) {
  const set = useCallback(
    (key: string, value: string | null | undefined) =>
      update((next) => {
        if (value === null || value === undefined || value === '') next.delete(key);
        else next.set(key, value);
      }),
    [update],
  );

  const toggle = useCallback(
    (key: string, value: string) =>
      update((next) => {
        const values = next.getAll(key);
        next.delete(key);
        for (const v of values.includes(value) ? values.filter((v) => v !== value) : [...values, value]) {
          next.append(key, v);
        }
      }),
    [update],
  );

  /** Replaces all of `key`'s values (none: removed). */
  const setAll = useCallback(
    (key: string, values: string[]) =>
      update((next) => {
        next.delete(key);
        for (const v of values) next.append(key, v);
      }),
    [update],
  );

  /** Every filter off, and the sort back to the default (newest first). */
  const clear = useCallback(
    () =>
      update((next) => {
        for (const k of [...new Set(next.keys())]) if (k !== EDIT_SHARE_PARAM) next.delete(k);
      }),
    [update],
  );

  const activeFilterCount = countFilters(params);

  // The same object while the filters are: memoised panels take it.
  return useMemo(
    () => ({
      params,
      search: params.toString(),
      /** The filters as they are now, changes not rendered yet included. */
      current,
      set,
      setAll,
      toggle,
      /**
       * Changes several keys at once (none lost). In the address, replaces the history
       * entry, unless `push`: for a jump elsewhere (a link to a tag or a collection) that
       * Back should undo.
       */
      edit: update,
      clear,
      activeFilterCount,
      /** Changes made and not rendered yet (the address's search only): `usePendingSearch`. */
      pending,
    }),
    [params, current, set, setAll, toggle, update, clear, activeFilterCount, pending],
  );
}

/**
 * `search` with the changes made to it and not rendered yet (`PendingFilters`): for the
 * filters themselves, which must show a click at once. The same object while there are
 * none. Renders again only for them, not for the library's other updates.
 */
export function usePendingSearch(search: LibrarySearch): LibrarySearch {
  const store = search.pending;
  const pending = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.get ?? noPending);
  const shown = useMemo(
    () =>
      pending && pending.toString() !== search.search
        ? { ...search, params: pending, search: pending.toString(), activeFilterCount: countFilters(pending) }
        : search,
    [search, pending],
  );
  // The same filters (the address caught up with those shown): the same object, so a
  // memoised sidebar doesn't render them again.
  const last = useRef(shown);
  if (shown.search !== last.current.search || shown.pending !== last.current.pending) last.current = shown;
  return last.current;
}
const noSubscribe = () => () => {};
const noPending = () => null;

/**
 * The address's parameter for the photo selected, when it's one (`/?collection=…&selected=<version id>`):
 * a link to a photo among the filters. Not a filter: left out of the library's search.
 */
export const SELECTED_PARAM = 'selected';

/**
 * The share whose filters the library is showing to change them (roadmap 8.18: Settings ›
 * Sharing's "See filters"): in the address, not a filter, kept when filters change.
 */
export const EDIT_SHARE_PARAM = 'editShare';

/** What the address has that isn't the library's search. */
const ADDRESS_ONLY = [SELECTED_PARAM, EDIT_SHARE_PARAM];

const withoutSelected = (params: URLSearchParams) => {
  if (!ADDRESS_ONLY.some((k) => params.has(k))) return params;
  const next = new URLSearchParams(params);
  for (const k of ADDRESS_ONLY) next.delete(k);
  return next;
};

/**
 * Library filters live in the URL (shareable, survive reloads) and use the same
 * parameter names as `GET /api/versions`, so the query string is passed through as-is
 * (but `selected`, the photo selected, which `useSelectedInAddress` keeps).
 */
export function useLibrarySearch() {
  const [address, setParams] = useSearchParams();
  const addressSearch = address.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const params = useMemo(() => withoutSelected(address), [addressSearch]);
  const [pending] = useState(() => new PendingFilters());
  const update = useCallback<Update>(
    (change, { push = false } = {}) => {
      // Shown by the filters now; the address (and the library) in a transition.
      const shown = latest(new URLSearchParams());
      change(shown);
      pending.set(withoutSelected(shown));
      setParams(
        (prev) => {
          const next = latest(prev);
          change(next);
          return next;
        },
        { replace: !push },
      );
    },
    [setParams, pending],
  );
  // Rendered what the address has: nothing pending (changes made since are still on their way).
  useLayoutEffect(() => {
    if (withoutSelected(latest(params)).toString() === params.toString()) pending.set(null);
  }, [params, pending]);
  const current = useCallback(() => withoutSelected(latest(params)), [params]);
  return useSearchOps(params, update, current, pending);
}

/**
 * The photo selected, as the address has it (`SELECTED_PARAM`), and how to change it:
 * in place, never an entry of the browser's history of its own.
 */
export function useSelectedInAddress() {
  const [address, setParams] = useSearchParams();
  const selected = address.get(SELECTED_PARAM);
  const setSelected = useCallback(
    (id: string | null) => {
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get(SELECTED_PARAM) === id)
        return;
      setParams(
        (prev) => {
          const next = latest(prev);
          if (id) next.set(SELECTED_PARAM, id);
          else next.delete(SELECTED_PARAM);
          return next;
        },
        { replace: true, preventScrollReset: true },
      );
    },
    [setParams],
  );
  return [selected, setSelected] as const;
}

/** The share being edited (`EDIT_SHARE_PARAM`), and how to stop. */
export function useEditedShare() {
  const [address, setParams] = useSearchParams();
  const id = address.get(EDIT_SHARE_PARAM);
  const stop = useCallback(
    () =>
      setParams(
        (prev) => {
          const next = latest(prev);
          next.delete(EDIT_SHARE_PARAM);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return [id, stop] as const;
}

/**
 * Filters like the library's, kept in the component's state rather than the address:
 * for a photo picker over the library (`PhotoPicker`), starting from `initial` (a query
 * string).
 */
export function useStateSearch(initial: string) {
  const [params, setParams] = useState(() => new URLSearchParams(initial));
  // What the changes made so far give, before they're rendered.
  const now = useRef(params);
  const update = useCallback<Update>((change) => {
    const next = new URLSearchParams(now.current);
    change(next);
    now.current = next;
    setParams(next);
  }, []);
  const current = useCallback(() => new URLSearchParams(now.current), []);
  return useSearchOps(params, update, current);
}

export type LibrarySearch = ReturnType<typeof useLibrarySearch>;
