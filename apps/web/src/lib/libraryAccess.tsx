/**
 * What the user may do with the library shown (roadmap 8.18): everything in their own;
 * in a share, what its role gives. Components ask (`useLibraryAccess`) and leave out what
 * they can't do (inputs, menu items, shortcuts), so a share's library keeps the same
 * layout as one's own.
 */
import { createContext, useContext } from 'react';

export interface LibraryAccess {
  /** Change the photos: curation, tags, metadata, collections, edits, the trash, imports. */
  edit: boolean;
  /** Have the original files: download them, and open photos in the developer. */
  originals: boolean;
  /** See the photos' tags, rating, flag, colour label and collection, and filter by them. */
  metadata: boolean;
}

export const FULL_ACCESS: LibraryAccess = { edit: true, originals: true, metadata: true };

const Context = createContext<LibraryAccess>(FULL_ACCESS);
export const LibraryAccessProvider = Context.Provider;
export const useLibraryAccess = () => useContext(Context);
