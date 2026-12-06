/**
 * The address's keys that say how the library is sorted, not what it shows: `sort`, and
 * `seed` for the random sort (the same seed, the same order). Filters leave them alone.
 */
export const SORT_PARAMS: readonly string[] = ['sort', 'seed'];

export const isSortParam = (key: string) => SORT_PARAMS.includes(key);

/** A new seed for the random sort: another shuffle. */
export const newSortSeed = () => Math.random().toString(36).slice(2, 8);
