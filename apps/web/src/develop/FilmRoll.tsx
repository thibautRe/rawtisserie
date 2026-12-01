import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useLibraryPhotos } from '../api/hooks.ts';
import { developPath, useLibraryScope } from '../lib/libraryScope.tsx';
import type { Photo } from '@rawtisserie/api';
import { FilmRoll as Roll } from '../library/FilmRoll.tsx';
import { filmRollSearch, savedLibraryView, updateLibraryView } from '../library/libraryView.ts';

/**
 * The library's photos (with the filters and sort it was left with) as a strip under
 * the developer, the current one in the middle. A click develops another one.
 */
export const FilmRoll = memo(function FilmRoll({ currentId }: { currentId: string }) {
  const navigate = useNavigate();
  const scope = useLibraryScope();
  // The library's query when the developer was opened: it doesn't change from one photo
  // to the next. And where the photo was in it, so its page is asked for first.
  // With the loupe on a selection when it was opened, those photos only.
  const [opened] = useState(() => {
    const view = savedLibraryView(scope.path);
    const { search, only } = filmRollSearch(view);
    const index = only ? view!.loupe!.only!.indexOf(currentId) : (view?.focusedIndex ?? 0);
    return { search, only, index: Math.max(0, index) };
  });
  const library = useLibraryPhotos(opened.search);
  const { items, want } = library;
  useEffect(() => want(opened.index, opened.index), [want, opened.index]);

  // Where the current photo is: where it was picked, or found among the pages in.
  const lastIndex = useRef(opened.index);
  const current = useMemo(
    () =>
      items[lastIndex.current]?.id === currentId ? lastIndex.current : items.findIndex((p) => p?.id === currentId),
    [items, currentId],
  );
  if (current >= 0) lastIndex.current = current;
  // Back in the library (or its loupe), the photo developed last is the one shown.
  useEffect(() => {
    updateLibraryView(
      { focusedId: currentId, ...(!opened.only && current >= 0 && { focusedIndex: current }) },
      scope.path,
    );
  }, [currentId, current, opened.only, scope.path]);

  const open = useCallback(
    (photo: Photo, index: number) => {
      lastIndex.current = index;
      navigate(developPath(scope, photo.id));
    },
    [navigate, scope],
  );

  if (!library.total) return null;
  return <Roll items={items} current={current} onRange={want} onSelect={open} />;
});
