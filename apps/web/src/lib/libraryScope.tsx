/**
 * Whose library the page shows (roadmap 8.18): one's own, or a share's, opened by its
 * audience. The library's reads (`useLibraryPhotos`, `useFacets`, `usePhoto`…) go
 * through `api`; a share's are `/api/shared/<key>`, which only read, within the share.
 */
import type { SharedLibrary } from '@rawtisserie/api';
import { createContext, useContext } from 'react';

export interface LibraryScope {
  /** Where the library's reads go: `/api`, or a share's `/api/shared/<key>`. */
  api: string;
  /** Where the library is in the app: `/`, or a share's `/shared/<key>`. */
  path: string;
  /** The share opened (null: one's own library). Its pages edit nothing. */
  share: SharedLibrary | null;
}

export const OWN_LIBRARY: LibraryScope = { api: '/api', path: '/', share: null };

/** A share's scope, by the key it was opened with (its id, or a link's token). */
export const shareScope = (key: string, share: SharedLibrary): LibraryScope => ({
  api: `/api/shared/${encodeURIComponent(key)}`,
  path: `/shared/${encodeURIComponent(key)}`,
  share,
});

const Context = createContext<LibraryScope>(OWN_LIBRARY);
export const LibraryScopeProvider = Context.Provider;
export const useLibraryScope = () => useContext(Context);

/** A query's cache key in this scope: one's own library's as they've always been, a share's apart. */
export const scopedKey = (scope: Pick<LibraryScope, 'api'>, key: readonly unknown[]): unknown[] =>
  scope.api === OWN_LIBRARY.api ? [...key] : ['shared', scope.api, ...key];

/** Where a version opens in the developer, in this scope. */
export const developPath = (scope: Pick<LibraryScope, 'path'>, id: string) =>
  `${scope.path === '/' ? '' : scope.path}/versions/${id}/develop`;
