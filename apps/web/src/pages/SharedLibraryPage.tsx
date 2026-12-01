/**
 * A share, as its audience opens it (roadmap 8.18): `/shared/<key>`, the share's id for
 * an account it's shared with, or a link's token for anyone with the link. The library
 * as it is (filters, sort, grid, loupe), through the share's scope (`LibraryScope`), with
 * nothing that edits: no import, curation, tags or collections to change. With the share
 * giving its originals, photos open in the developer, which saves nothing.
 */
import {
  Badge,
  Box,
  Button,
  Center,
  Flex,
  HStack,
  Heading,
  IconButton,
  Input,
  InputGroup,
  Spinner,
  Stack,
  Text,
} from '@chakra-ui/react';
import type { Photo } from '@rawtisserie/api';
import { Eye, Filter, Maximize, Search, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { fetchVersionPosition, useLibraryPhotos } from '../api/hooks.ts';
import { useSharedLibrary } from '../api/shares.ts';
import { AppMenu } from '../components/AppMenu.tsx';
import { PanelDrawer } from '../components/PanelDrawer.tsx';
import { useStableCallback } from '../develop/useStableCallback.ts';
import { HEADER_SIZE } from '../lib/headerSize.ts';
import { isTyping } from '../lib/keys.ts';
import { LibraryScopeProvider, developPath, shareScope, useLibraryScope } from '../lib/libraryScope.tsx';
import { useNarrow } from '../lib/useNarrow.ts';
import { FilterActions, FilterCount, FilterSidebar } from '../library/FilterSidebar.tsx';
import { CaptureDetails, PANEL_PROPS } from '../library/InfoPanel.tsx';
import { LibraryStatusBar, SelectionBar, useColumns } from '../library/LibraryStatusBar.tsx';
import { Loupe } from '../library/Loupe.tsx';
import { PhotoGrid } from '../library/PhotoGrid.tsx';
import { SortSelect } from '../library/SortSelect.tsx';
import { type LibraryReturnState, saveLibraryView, savedLibraryView } from '../library/libraryView.ts';
import { useGridSelection } from '../library/useGridSelection.ts';
import { useLibrarySearch } from '../library/useLibrarySearch.ts';

/** Opens the share (`:key`) and gives its pages its scope. */
export function SharedLayout() {
  const key = useParams().key!;
  const location = useLocation();
  const { data: share, error } = useSharedLibrary(key);
  const scope = useMemo(() => share && shareScope(key, share), [key, share]);
  if (error instanceof ApiError && error.status === 401)
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (error)
    return (
      <Center h="full" p="6">
        <Stack align="center" gap="3" textAlign="center" maxW="md">
          <Heading size="lg">This share can’t be opened</Heading>
          <Text color="fg.muted">
            {error instanceof ApiError && error.status === 404
              ? 'The link may have expired or been revoked, or the share was stopped. Ask whoever sent it.'
              : error.message}
          </Text>
          <Button asChild variant="outline">
            <Link to="/">Go to your library</Link>
          </Button>
        </Stack>
      </Center>
    );
  if (!scope)
    return (
      <Center h="full">
        <Spinner color="orange.solid" />
      </Center>
    );
  return (
    <LibraryScopeProvider value={scope}>
      <Outlet />
    </LibraryScopeProvider>
  );
}

export function SharedLibraryPage() {
  const scope = useLibraryScope();
  const share = scope.share!;
  const search = useLibrarySearch();
  const narrow = useNarrow();
  const navigate = useNavigate();
  const location = useLocation();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const library = useLibraryPhotos(search.search);
  const { items, total } = library;

  // Coming back from the developer: where it was, as the library does.
  const [restored] = useState(() => {
    const focus = (location.state as LibraryReturnState | null)?.focus ?? null;
    const view = savedLibraryView(scope.path);
    const same = view?.search === search.search;
    return {
      scrollTop: same ? view.scrollTop : 0,
      selection: focus ? [focus] : same ? view.selection : [],
      focusedId: focus ?? (same ? view.focusedId : null),
      focusedIndex: same ? view.focusedIndex : undefined,
    };
  });
  const grid = useGridSelection(items, restored, { scope: search.search, total });
  const { photos, selection, focusedId, focusedIndex } = grid;
  const scrollTop = useRef(restored.scrollTop);
  const [loupe, setLoupe] = useState<string | null>(null);
  const save = () =>
    saveLibraryView(
      { search: search.search, scrollTop: scrollTop.current, selection: [...selection], focusedId, focusedIndex },
      scope.path,
    );
  const latestSave = useRef(save);
  latestSave.current = save;
  useEffect(() => latestSave.current(), [search.search, selection, focusedId]);
  useEffect(() => () => latestSave.current(), []);
  // A photo to come back to whose page isn't in: ask for it.
  useEffect(() => {
    const id = restored.focusedId;
    if (!id || items.some((p) => p?.id === id)) return;
    void fetchVersionPosition(search.search, id, scope.api)
      .then(({ index }) => index !== null && library.want(index, index))
      .catch(() => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [columns, setColumns, columnRange] = useColumns(narrow);
  const loupeStart = focusedId ?? [...selection][0] ?? null;
  const loupeRun = useMemo(() => {
    const at = loupe ? items.findIndex((p) => p?.id === loupe) : -1;
    if (at < 0) return { photos, start: 0, end: total };
    let [start, end] = [at, at];
    while (start > 0 && items[start - 1]) start--;
    while (end < items.length && items[end]) end++;
    return { photos: items.slice(start, end) as Photo[], start, end };
  }, [loupe, items, photos, total]);

  // The developer needs the original: only when the share gives them, and not on phones (10.2).
  const canDevelop = share.allowOriginals && !narrow;
  const develop = useCallback((id: string) => navigate(developPath(scope, id)), [navigate, scope]);
  const tap = useStableCallback((_e: React.MouseEvent, photo: Photo) =>
    grid.count ? grid.toggle(photo.id) : setLoupe(photo.id),
  );
  const longPress = useCallback((photo: Photo) => grid.toggle(photo.id), [grid.toggle]);

  useEffect(() => {
    if (loupe) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.altKey || document.querySelector('[role="dialog"], [role="menu"][data-state="open"]'))
        return;
      const key = e.key.toLowerCase();
      const move = (delta: number) => {
        const missing = grid.step(delta, e.shiftKey);
        if (missing !== null) library.want(missing, missing);
      };
      if ((e.metaKey || e.ctrlKey) && key === 'a') grid.selectAll();
      else if (e.metaKey || e.ctrlKey) return;
      else if (key === 'arrowright') move(1);
      else if (key === 'arrowleft') move(-1);
      else if (key === 'arrowdown') move(columns);
      else if (key === 'arrowup') move(-columns);
      else if ((key === ' ' || key === 'e') && (loupeStart ?? photos[0])) setLoupe(loupeStart ?? photos[0]!.id);
      else if ((key === 'd' || key === 'enter') && focusedId && canDevelop) develop(focusedId);
      else if (key === 'escape') grid.clear();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loupe, loupeStart, photos, library, focusedId, columns, grid, canDevelop, develop]);

  const single = grid.count === 1 && !grid.allMatching ? grid.selected[0] : undefined;
  const sortSelect = <SortSelect search={search} />;

  return (
    <Flex h="full" position="relative">
      <PanelDrawer
        narrow={narrow}
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        placement="start"
        title="Sort and filter"
        badge={<FilterCount search={search} />}
        actions={<FilterActions search={search} />}
      >
        {narrow && (
          <Box px="3" pt="3" pb="1.5" bg="bg.panel">
            {sortSelect}
          </Box>
        )}
        <FilterSidebar search={search} title={!narrow} />
      </PanelDrawer>

      <Flex direction="column" flex="1" minW="0">
        <HStack px="3" py="2" borderBottomWidth="1px" gap={{ base: '2', md: '3' }} bg="bg.panel">
          <AppMenu />
          <Stack gap="0" minW="0" flexShrink={1}>
            <HStack gap="1.5" minW="0">
              <Users size={14} aria-hidden />
              <Text fontWeight="semibold" truncate>
                {share.name}
              </Text>
            </HStack>
            <Text textStyle="xs" color="fg.muted" truncate>
              {share.own ? 'As the people you shared it with see it' : `Shared by ${share.ownerName}`}
            </Text>
          </Stack>
          <InputGroup startElement={<Search size={14} />} maxW={{ md: 'xs' }} flex={{ base: '1', md: 'initial' }}>
            <Input
              size={HEADER_SIZE}
              placeholder="Search filename, title, tags…"
              defaultValue={search.params.get('q') ?? ''}
              onChange={(e) => search.set('q', e.target.value)}
            />
          </InputGroup>
          {narrow ? (
            <IconButton
              size={HEADER_SIZE}
              variant="outline"
              aria-label="Sort and filter"
              onClick={() => setFiltersOpen(true)}
              position="relative"
            >
              <Filter />
              {search.activeFilterCount > 0 && (
                <Badge size="xs" colorPalette="orange" variant="solid" position="absolute" top="-1.5" insetEnd="-1.5">
                  {search.activeFilterCount}
                </Badge>
              )}
            </IconButton>
          ) : (
            <>
              {sortSelect}
              <Box flex="1" />
              <Badge variant="subtle" title="Nothing you do here changes the photos">
                <Eye size={12} /> View only
              </Badge>
              <Button
                size={HEADER_SIZE}
                variant="outline"
                disabled={!photos.length}
                onClick={() => setLoupe(loupeStart ?? photos[0]!.id)}
                title="Culling view (Space)"
              >
                <Maximize /> View
              </Button>
            </>
          )}
        </HStack>

        {library.isPending ? (
          <Center flex="1">
            <Spinner color="orange.solid" />
          </Center>
        ) : total === 0 ? (
          <Center flex="1">
            <Stack align="center" gap="3" textAlign="center" maxW="md">
              <Heading size="lg">
                {search.activeFilterCount ? 'No photos match these filters' : 'Nothing shared here yet'}
              </Heading>
              {search.activeFilterCount > 0 && (
                <Button variant="outline" onClick={search.clear}>
                  Clear filters
                </Button>
              )}
            </Stack>
          </Center>
        ) : (
          <PhotoGrid
            items={items}
            selection={selection}
            focusedId={focusedId}
            focusedIndex={focusedIndex}
            columns={columns}
            onRange={library.want}
            initialScrollTop={restored.scrollTop}
            onScroll={(top) => (scrollTop.current = top)}
            onClick={narrow ? tap : grid.onClick}
            onOpen={canDevelop ? (photo) => develop(photo.id) : (photo) => setLoupe(photo.id)}
            onLongPress={narrow ? longPress : undefined}
          />
        )}
        {narrow && grid.count > 0 ? (
          <SelectionBar
            selected={grid.count}
            total={photos.length}
            onSelectAll={grid.selectAll}
            // Nothing to change: the details are the loupe's.
            onDetails={() => loupeStart && setLoupe(loupeStart)}
            onDone={grid.clear}
          />
        ) : (
          <LibraryStatusBar
            selected={grid.count}
            allMatching={grid.allMatching}
            total={total}
            developing={0}
            loading={library.isFetching && !library.isPending}
            columns={columns}
            range={columnRange}
            onColumnsChange={setColumns}
          />
        )}
      </Flex>

      {single && !narrow && (
        <Box {...PANEL_PROPS} overflowY="auto" p="3" bg="bg.panel">
          <Stack gap="2">
            <Text fontWeight="semibold" truncate>
              {single.title ?? single.filename}
            </Text>
            {single.description && <Text textStyle="sm">{single.description}</Text>}
            <CaptureDetails photo={single} />
            {canDevelop && (
              <Button size="sm" variant="outline" onClick={() => develop(single.id)}>
                Open in the developer
              </Button>
            )}
          </Stack>
        </Box>
      )}

      {loupe && loupeRun.photos.some((p) => p.id === loupe) && (
        <Loupe
          photos={loupeRun.photos}
          startId={loupe}
          hasMore={loupeRun.end < total}
          offset={loupeRun.start}
          total={total}
          onLoadMore={() => library.want(loupeRun.end, loupeRun.end)}
          onClose={(id) => {
            setLoupe(null);
            if (narrow) grid.clear();
            else grid.selectOne(id);
          }}
          onDevelop={canDevelop ? develop : undefined}
        />
      )}
    </Flex>
  );
}
