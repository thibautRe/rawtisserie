import { MAX_FILTER_IDS } from '@rawtisserie/api';
import { countFilters } from './useLibrarySearch.ts';

/**
 * Where the library was when it was left (its query string, scroll position, selection),
 * so that going back to it from the developer restores it like the browser's back
 * button would. Kept for the tab's session.
 */
export interface LibraryView {
  /** The URL's query string (filters and sort), without `?`. */
  search: string;
  scrollTop: number;
  selection: string[];
  focusedId: string | null;
  /** Where the focused photo is in the list, so the film roll asks for its page first. */
  focusedIndex?: number;
  /**
   * The loupe was open (the developer opened from it): coming back opens it again, on
   * the photo developed last (`focusedId`). `only`: it went through those photos only.
   */
  loupe?: { only: string[] | null } | null;
}

const KEY = 'library.view';

export function saveLibraryView(view: LibraryView) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(view));
  } catch {
    // Storage full or unavailable: going back just starts at the top.
  }
}

/** Change the saved view (the developer moves the focus to the photo it shows). */
export function updateLibraryView(patch: Partial<LibraryView>) {
  const view = savedLibraryView();
  if (view) saveLibraryView({ ...view, ...patch });
}

/**
 * The query the developer's film roll lists: the library's, or with the loupe opened on
 * a selection, those photos only (in the library's order, by `id`, if not too many).
 */
export function filmRollSearch(view: LibraryView | null): { search: string; only: boolean } {
  const only = view?.loupe?.only;
  if (!view || !only?.length || only.length > MAX_FILTER_IDS) return { search: view?.search ?? '', only: false };
  const params = new URLSearchParams(view.search);
  params.delete('id');
  for (const id of only) params.append('id', id);
  return { search: params.toString(), only: true };
}

export function savedLibraryView(): LibraryView | null {
  try {
    const view = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as LibraryView | null;
    return view && typeof view.search === 'string' ? view : null;
  } catch {
    return null;
  }
}

/** The library's URL, with the filters and sort it was left with. */
export function libraryPath(): string {
  const search = savedLibraryView()?.search;
  return search ? `/?${search}` : '/';
}

/** What `navigate(libraryPath(), { state })` passes: the version to show in the grid. */
export interface LibraryReturnState {
  focus?: string;
}

/**
 * Where a photo picker over the library (`PhotoPicker`) starts: the library's filters
 * as it was left (`saved`, its query string), the sort with them; without any filter
 * there (or no library visited in this tab), the photo's collection, if it's in one;
 * otherwise everything.
 */
export function pickerStart(saved: string | undefined, collectionId: string | null): string {
  const params = new URLSearchParams(saved ?? '');
  if (countFilters(params) > 0 || !collectionId) return params.toString();
  params.set('collection', collectionId);
  return params.toString();
}

/** `pickerStart` from the library as it was left in this tab. */
export function photoPickerStart(collectionId: string | null): string {
  return pickerStart(savedLibraryView()?.search, collectionId);
}
