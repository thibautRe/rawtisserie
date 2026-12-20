/**
 * The address's keys that say how the library is sorted, not what it shows: `sort`, and
 * `seed` for the random sort (the same seed, the same order). Filters leave them alone.
 */
export const SORT_PARAMS: readonly string[] = ['sort', 'seed'];

export const isSortParam = (key: string) => SORT_PARAMS.includes(key);

/** A new seed for the random sort: another shuffle. */
export const newSortSeed = () => Math.random().toString(36).slice(2, 8);

/**
 * The sort an import is shown in: in the order it was shot (`capturedAsc`), as the
 * card or the folder had it. Picking an import sets it; clearing the filters goes back
 * to the default (newest first).
 */
export const IMPORT_SORT = 'capturedAsc';

/** `next` sorted as an import is shown (`IMPORT_SORT`). */
export function sortAsImport(next: URLSearchParams) {
  next.set('sort', IMPORT_SORT);
  next.delete('seed');
}
