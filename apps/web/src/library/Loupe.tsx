/**
 * The culling loupe: one photo at a time over the whole window, from the library grid.
 * Arrow keys move, ratings, flags and colour labels are one key each (moving on to the
 * next photo with auto-advance), and a click or Z zooms to 100 % with tiles rendered
 * by the server (`/api/versions/:id/zoom`). Alt+F shows where the photo is in focus over it
 * (roadmap 8.9). The zoom stays where it is from one photo to the next, to compare the
 * focus across a burst. With `details` (phones, where the library's info panel is
 * otherwise a selection away), the photo's details sit below
 * it: the loupe scrolls to them.
 */
import {
  Box,
  Button,
  Circle,
  Center,
  Flex,
  HStack,
  IconButton,
  Image,
  Menu,
  Portal,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import {
  Check,
  ChevronDown,
  ChevronsRight,
  EllipsisVertical,
  Focus,
  Info,
  LayoutGrid,
  Aperture,
  Star,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useZoomInfo } from '../api/hooks.ts';
import { type BulkPatch, COLOR_LABELS, type Photo } from '@rawtisserie/api';
import { useZoom } from '../develop/useZoom.ts';
import type { ZoomLayout } from '../develop/zoom.ts';
import { captureLine, formatDateTime } from '../lib/format.ts';
import { useBackCloses } from '../lib/useBackCloses.ts';
import { useElementSize } from '../lib/useElementSize.ts';
import { useNarrow } from '../lib/useNarrow.ts';
import { FOCUS_SHORTCUT, commandLabel, isFocusToggle } from '../lib/keys.ts';
import { LABEL_COLORS } from './FilterSidebar.tsx';
import { FilmRoll } from './FilmRoll.tsx';
import { FocusOverlay } from '../components/FocusOverlay.tsx';
import { WaitSpinner } from '../components/WaitSpinner.tsx';
import { useFocusView } from '../lib/focusOverlay.ts';
import { MAX_COMPARE, advancesOn, loupeOrder, tileLevel, tileUrl, visibleTiles } from './loupe.ts';
import { LoupeCompare } from './LoupeCompare.tsx';
import { TileLoader } from './tileLoader.ts';
import { useTagShortcuts } from './useTagShortcuts.tsx';
import { toaster } from '../components/toaster.tsx';
import { pasteByKey } from '../develop/editClipboard.ts';
import { displayTag } from '../lib/tags.ts';
import { developPath, useLibraryScope } from '../lib/libraryScope.tsx';
import { Link } from 'react-router';

interface Props {
  /** What the library lists now (it may have dropped photos rated out of its filters). */
  photos: Photo[];
  startId: string;
  hasMore: boolean;
  onLoadMore: () => void;
  /** Where the first of `photos` is in the library's list, and how many it lists. */
  offset?: number;
  total?: number;
  /** Rate, flag or label a photo (none: the loupe only shows them, as in the trash). */
  onChange?: (id: string, patch: BulkPatch) => void;
  /** Paste the copied settings onto a photo (Ctrl+V; with Shift, appending every module). */
  onPaste?: (id: string, appendAll: boolean) => void;
  /** Closed on this photo. */
  onClose: (id: string) => void;
  onDevelop?: (id: string) => void;
  /** Shown on this photo (the first, then after each move). */
  onShow?: (id: string) => void;
  /** The photo's details, below the loupe (which then scrolls). */
  details?: (photo: Photo) => ReactNode;
  /** Opened comparing its photos side by side (C in the library). */
  compare?: boolean;
}

/** How long a photo must stay before its zoom levels are asked (which decodes it on the server). */
const ZOOM_INFO_DELAY_MS = 300;
/** The previews loaded ahead, relative to the photo shown (culling mostly goes forward). */
const PRELOAD = [1, 2, 3, -1];
/** Load the next page once the loupe is this close to the end of the list. */
const LOAD_MORE_AHEAD = 5;

/** The culling buttons: big enough for a finger on phones, small on wider screens. */
const TOUCH_SIZE = { base: 'sm', md: 'xs' } as const;
/** The rating, flags and labels' buttons: a little larger on phones, against mistaps. */
const BAR_SIZE = { base: 'md', md: 'xs' } as const;

const stored = (key: string, fallback: boolean) => {
  const v = localStorage.getItem(key);
  return v === null ? fallback : v === 'true';
};

export function Loupe({
  photos,
  startId,
  hasMore,
  onLoadMore,
  offset: offsetNow = 0,
  total,
  onChange,
  onPaste,
  onClose,
  onDevelop,
  onShow,
  details,
  compare = false,
}: Props) {
  const [opened] = useState(() => photos.map((p) => p.id));
  const [offset] = useState(offsetNow);
  const order = useMemo(() => loupeOrder(opened, photos), [opened, photos]);
  // Every photo seen, with the changes made here: a photo rated out of the library's
  // filters is gone from `photos`, but stays in the loupe until it closes.
  const seen = useRef(new Map<string, Photo>());
  // Taken from the library when it has a new one: a change made here (a flag, a tag)
  // stays until the library's list has it, rather than being undone by the list as it
  // was a moment before (a second key press would then repeat the first).
  const given = useRef(new Map<string, Photo>());
  for (const p of photos) {
    if (given.current.get(p.id) === p) continue;
    given.current.set(p.id, p);
    seen.current.set(p.id, p);
  }
  const [id, setId] = useState(startId);
  const index = Math.max(0, order.indexOf(id));
  const photo = seen.current.get(id)!;
  // Phones: Back closes it, as it would a page (roadmap 10.1). Its entry first, so that
  // what `onShow` puts in the address isn't in the one Back returns to.
  const narrow = useNarrow();
  useBackCloses(narrow, () => onClose(id));
  useEffect(() => onShow?.(id), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const below = useRef<HTMLDivElement>(null);

  const [autoAdvance, setAutoAdvance] = useState(() => stored('loupe.autoAdvance', true));
  const [showInfo, setShowInfo] = useState(() => stored('loupe.info', true));
  const [showFocus, setShowFocus] = useState(() => stored('loupe.focus', false));
  useEffect(() => localStorage.setItem('loupe.focus', String(showFocus)), [showFocus]);
  useEffect(() => localStorage.setItem('loupe.autoAdvance', String(autoAdvance)), [autoAdvance]);
  useEffect(() => localStorage.setItem('loupe.info', String(showInfo)), [showInfo]);

  // Its photos side by side (C): all of them, so a few (a selection).
  const [comparing, setComparing] = useState(compare);
  const canCompare = !hasMore && order.length >= 2 && order.length <= MAX_COMPARE;
  const compared = comparing && canCompare;

  const go = (to: number) => {
    const next = order[Math.min(order.length - 1, Math.max(0, to))];
    if (next) setId(next);
  };
  useEffect(() => {
    if (hasMore && index >= order.length - LOAD_MORE_AHEAD) onLoadMore();
  }, [index, order.length, hasMore]); // eslint-disable-line react-hooks/exhaustive-deps

  // The loupe's photos in a film roll, with the changes made here.
  const roll = order.map((id) => seen.current.get(id));
  const onRollRange = (_start: number, end: number) => {
    if (hasMore && end >= order.length - LOAD_MORE_AHEAD) onLoadMore();
  };

  const [, forceRender] = useReducer((n: number) => n + 1, 0);
  const change = (patch: BulkPatch) => {
    if (!onChange) return;
    seen.current.set(photo.id, { ...photo, ...patch });
    onChange(photo.id, patch);
    if (autoAdvance && advancesOn(patch)) go(index + 1);
    else forceRender();
  };

  // Preload (and decode) the next previews and the one before, and note their sizes:
  // the stage is laid out from them, so a photo shown before its own `onLoad` would
  // otherwise leave it hidden (black) for a moment.
  const sizes = useRef(new Map<string, { url: string; width: number; height: number }>());
  const preloads = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    const wanted = new Map<string, string>();
    for (const d of PRELOAD) {
      const p = seen.current.get(order[index + d] ?? '');
      if (p?.previewUrl && sizes.current.get(p.id)?.url !== p.previewUrl) wanted.set(p.previewUrl, p.id);
    }
    for (const [url, img] of preloads.current) {
      if (wanted.has(url)) continue;
      img.src = '';
      preloads.current.delete(url);
    }
    for (const [url, photoId] of wanted) {
      if (preloads.current.has(url)) continue;
      const img = new window.Image();
      img.src = url;
      preloads.current.set(url, img);
      img
        .decode()
        .then(() => sizes.current.set(photoId, { url, width: img.naturalWidth, height: img.naturalHeight }))
        .catch(() => {})
        .finally(() => preloads.current.delete(url));
    }
  }, [index, order]);
  useEffect(
    () => () => {
      for (const img of preloads.current.values()) img.src = '';
    },
    [],
  );

  // ── Zoom ──
  const [win, size] = useElementSize<HTMLDivElement>();
  const stage = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<ZoomLayout | null>(null);
  // A swipe goes to the next or previous photo (phones), as the arrow keys do.
  // Not while comparing: a click there picks a photo.
  const { view: zoom, zoomTo } = useZoom(win, stage, layoutRef, !compared, {
    clickToggles: true,
    onSwipe: (direction) => go(index + direction),
  });
  const [dwelled, setDwelled] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDwelled(id), ZOOM_INFO_DELAY_MS);
    return () => clearTimeout(t);
  }, [id]);
  // Asked at once when the focus is shown: it comes with the zoom levels.
  const scope = useLibraryScope();
  const zoomInfo = useZoomInfo(photo, dwelled === id || zoom !== null || showFocus);
  const info = zoomInfo.data;
  const level = info?.levels[0];
  const focus = useFocusView(
    showFocus ? (info?.focus?.map ?? null) : null,
    info?.focus && level
      ? { mapping: info.focus.mapping, width: level.width, height: level.height, key: `${id}/${info.key}` }
      : null,
  );
  const preview = sizes.current.get(id) ?? null;

  const dpr = window.devicePixelRatio || 1;
  // Full size: what the server says, or until then estimated from the preview and the sensor.
  const source = info?.levels[0] ?? estimateSource(photo, preview);
  const fit = source && size.width ? Math.min(size.width / source.width, size.height / source.height) : 0;
  layoutRef.current =
    source && fit
      ? {
          windowWidth: size.width,
          windowHeight: size.height,
          fitWidth: source.width * fit,
          fitHeight: source.height * fit,
          fitScale: fit * dpr,
          sourceWidth: source.width,
          sourceHeight: source.height,
          dpr,
        }
      : null;
  const layout = layoutRef.current;

  const tiles = useMemo(() => {
    if (!info || !zoom || !layout || !preview) return [];
    const level = tileLevel(info, zoom.scale, preview.width);
    return level === null ? [] : visibleTiles(info, level, layout, zoom);
  }, [info, zoom, JSON.stringify(layout), preview]); // eslint-disable-line react-hooks/exhaustive-deps
  const [, tileLoaded] = useReducer((n: number) => n + 1, 0);
  const [loader] = useState(() => new TileLoader(tileLoaded));
  useEffect(() => () => loader.dispose(), [loader]);
  const urls = info ? tiles.map((t) => tileUrl(photo.id, info, t, scope.api)) : [];
  useEffect(() => loader.want(urls), [urls.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const tilesLoaded = urls.filter((u) => loader.get(u)).length;
  // The focus overlay waits for the zoom levels (which bring the map), then for the map.
  const focusPending = showFocus && (zoomInfo.isPending || (!!info?.focus && !focus));
  const waiting = !photo.previewUrl || (zoom !== null && tilesLoaded < urls.length) || focusPending;

  // The tags' shortcuts toggle a tag on the photo shown. Before the loupe's keys: they
  // listen first, so a key continuing a sequence isn't also the loupe's.
  const toggleTag = (tag: string) => {
    if (!onChange) return;
    const has = photo.tags.includes(tag);
    seen.current.set(photo.id, {
      ...photo,
      tags: has ? photo.tags.filter((t) => t !== tag) : [...photo.tags, tag].sort(),
    });
    onChange(photo.id, has ? { removeTags: [tag] } : { addTags: [tag] });
    forceRender();
    toaster.create({
      type: 'success',
      title: has ? `Removed ${displayTag(tag)}` : `Tagged ${displayTag(tag)}`,
      duration: 1500,
    });
  };
  const tagSequence = useTagShortcuts(onChange ? toggleTag : null);

  // ── Keys ──
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable]')) return;
    if (isFocusToggle(e)) {
      if (!e.repeat) setShowFocus((s) => !s);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.altKey) return;
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (key !== 'v' || !onPaste) return;
      // Not the library's paste; the paste event brings a copy from another tab or server.
      e.stopPropagation();
      const [id, appendAll] = [photo.id, e.shiftKey];
      pasteByKey(() => onPaste(id, appendAll));
      return;
    }
    if (!onChange && /^[0-9pxua]$/.test(key)) return;
    if (/^[0-5]$/.test(key)) change({ rating: photo.rating === Number(key) ? 0 : Number(key) });
    else if (/^[6-9]$/.test(key)) {
      const label = COLOR_LABELS[Number(key) - 6]!;
      change({ colorLabel: photo.colorLabel === label ? null : label });
    } else if (key === 'p') change({ flag: photo.flag === 'picked' ? null : 'picked' });
    else if (key === 'x') change({ flag: photo.flag === 'rejected' ? null : 'rejected' });
    else if (key === 'u') change({ flag: null });
    else if (key === 'arrowright' || key === 'arrowdown' || key === 'pagedown') go(index + 1);
    else if (key === 'arrowleft' || key === 'arrowup' || key === 'pageup') go(index - 1);
    else if (key === 'home') go(0);
    else if (key === 'end') go(order.length - 1);
    else if (key === 'z' && !compared) zoomTo(zoom ? null : 1);
    else if (key === 'c' && canCompare) setComparing((c) => !c);
    else if (key === 'a') setAutoAdvance((a) => !a);
    else if (key === 'i') setShowInfo((s) => !s);
    else if ((key === 'd' || key === 'enter') && onDevelop) onDevelop(photo.id);
    else if (key === 'escape' || key === 'e' || key === ' ') onClose(photo.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Before the library's own shortcuts (capture), which the loupe's replace.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const scale = zoom?.scale ?? layout?.fitScale;
  const rejected = photo.flag === 'rejected';

  // On a phone, each in a slot as wide as a star's button, so they line up under the stars.
  const labels = onChange && (
    <HStack gap={{ base: '0', md: '1.5' }}>
      {COLOR_LABELS.map((label, i) => (
        <Center
          key={label}
          as="button"
          boxSize={{ base: '10', md: 'auto' }}
          cursor="pointer"
          aria-label={`${label} label (${i + 6})`}
          title={`${label[0]!.toUpperCase()}${label.slice(1)} (${i + 6})`}
          onClick={() => change({ colorLabel: photo.colorLabel === label ? null : label })}
        >
          <Circle
            size={{ base: '6', md: '3.5' }}
            bg={LABEL_COLORS[label]}
            opacity={photo.colorLabel === label ? 1 : 0.3}
            borderWidth={photo.colorLabel === label ? '2px' : 0}
            borderColor="fg"
          />
        </Center>
      ))}
    </HStack>
  );

  const loupe = (
    <Flex
      direction="column"
      // The panels' grey around the photo, its bars and film roll on it too (the app's look).
      bg="bg.panel"
      color="fg"
      userSelect="none"
      {...(details ? { h: '100dvh', position: 'relative' } : { position: 'fixed', inset: '0', zIndex: 'modal' })}
    >
      {tagSequence}
      {showInfo && (
        <HStack px="3" py="2" gap="3" flexShrink="0">
          <Text fontWeight="medium" truncate>
            {photo.filename}
            {photo.versionCount > 1 && (
              <Text as="span" color="fg.muted">
                {' '}
                · {photo.versionName ?? `Version ${photo.versionIndex}`}
              </Text>
            )}
          </Text>
          <Text
            color="fg.muted"
            textStyle="sm"
            whiteSpace="nowrap"
            fontFamily="numeric"
            fontVariantNumeric="tabular-nums"
          >
            {offset + index + 1} / {total ?? `${order.length}${hasMore ? '+' : ''}`}
          </Text>
          <Box flex="1" />
          {scale !== undefined && !compared && (
            <Button
              size="sm"
              variant="ghost"
              color="fg.muted"
              minW="12"
              px="2"
              fontFamily="numeric"
              fontVariantNumeric="tabular-nums"
              hideBelow="md"
              title={zoom ? 'Fit the photo (Z, or click it)' : 'Zoom to 100 % (Z, or click the photo)'}
              onClick={() => zoomTo(zoom ? null : 1)}
            >
              {zoom ? `${Math.round(scale * 100)} %` : 'Fit'}
            </Button>
          )}
          {/* Phones: the toggles in a menu, to leave the name and the count room. */}
          {narrow ? (
            <Menu.Root positioning={{ placement: 'bottom-end' }}>
              <Menu.Trigger asChild>
                <IconButton size="sm" variant="ghost" color="fg" aria-label="Loupe options" title="Loupe options">
                  <EllipsisVertical />
                </IconButton>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content minW="56">
                    {onChange && (
                      <Menu.CheckboxItem value="autoAdvance" checked={autoAdvance} onCheckedChange={setAutoAdvance}>
                        <ChevronsRight /> Auto-advance
                        <Menu.ItemIndicator />
                      </Menu.CheckboxItem>
                    )}
                    <Menu.CheckboxItem
                      value="compare"
                      checked={compared}
                      disabled={!canCompare}
                      onCheckedChange={setComparing}
                    >
                      <LayoutGrid /> Compare side by side
                      <Menu.ItemIndicator />
                    </Menu.CheckboxItem>
                    <Menu.CheckboxItem value="focus" checked={showFocus} onCheckedChange={setShowFocus}>
                      <Focus /> Show where it’s in focus
                      <Menu.ItemIndicator />
                    </Menu.CheckboxItem>
                    {onDevelop && (
                      // A link: Cmd/Ctrl+click develops it in another tab.
                      <Menu.Item value="develop" asChild>
                        <Link to={developPath(scope, photo.id)}>
                          <Aperture /> Develop
                        </Link>
                      </Menu.Item>
                    )}
                    <Menu.Item value="hide" onSelect={() => setShowInfo(false)}>
                      <Info /> Hide the bars
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          ) : (
            <>
              {onChange && (
                <Switch.Root
                  size="sm"
                  colorPalette="orange"
                  checked={autoAdvance}
                  onCheckedChange={(e) => setAutoAdvance(e.checked)}
                  title="Move on after a rating or a flag (A)"
                >
                  <Switch.HiddenInput />
                  <Switch.Control />
                  <Switch.Label hideBelow="md">Auto-advance</Switch.Label>
                </Switch.Root>
              )}
              <IconButton
                size="sm"
                variant={compared ? 'subtle' : 'ghost'}
                color="fg"
                aria-label="Compare side by side (C)"
                aria-pressed={compared}
                title={
                  canCompare
                    ? 'Compare side by side (C)'
                    : `Compare side by side (C): open the loupe on 2 to ${MAX_COMPARE} selected photos`
                }
                disabled={!canCompare}
                onClick={() => setComparing((c) => !c)}
              >
                <LayoutGrid />
              </IconButton>
              <IconButton
                size="sm"
                variant={showFocus ? 'subtle' : 'ghost'}
                color="fg"
                aria-label={`Show where the photo is in focus (${commandLabel(FOCUS_SHORTCUT)})`}
                aria-pressed={showFocus}
                title={`Show where the photo is in focus (${commandLabel(FOCUS_SHORTCUT)})`}
                onClick={() => setShowFocus((s) => !s)}
              >
                <Focus />
              </IconButton>
              {onDevelop && (
                <IconButton size="sm" variant="ghost" color="fg" aria-label="Develop (D)" title="Develop (D)" asChild>
                  <Link to={developPath(scope, photo.id)}>
                    <Aperture />
                  </Link>
                </IconButton>
              )}
              <IconButton
                size="sm"
                variant="ghost"
                color="fg"
                aria-label="Hide the details (I)"
                title="Hide the details (I)"
                onClick={() => setShowInfo(false)}
              >
                <Info />
              </IconButton>
            </>
          )}
          <IconButton
            size="sm"
            variant="ghost"
            color="fg"
            aria-label="Close (Esc)"
            title="Close (Esc)"
            onClick={() => onClose(photo.id)}
          >
            <X />
          </IconButton>
        </HStack>
      )}

      {/* With details below, a vertical swipe at fit scrolls to them. */}
      <Box
        ref={win}
        flex="1"
        minH="0"
        position="relative"
        overflow="hidden"
        touchAction={details && !zoom ? 'pan-y' : 'none'}
        cursor={compared ? undefined : 'zoom-in'}
      >
        {/* Always there, so that the preview loads (its size makes the layout). */}
        <Box
          ref={stage}
          position="absolute"
          top="0"
          left="0"
          lineHeight="0"
          transformOrigin="0 0"
          visibility={layout ? 'visible' : 'hidden'}
          style={{ width: layout?.fitWidth ?? 0, height: layout?.fitHeight ?? 0 }}
        >
          {photo.thumbUrl && (
            <Image src={photo.thumbUrl} alt="" position="absolute" inset="0" w="full" h="full" draggable={false} />
          )}
          {photo.previewUrl && (
            <Image
              key={photo.previewUrl}
              src={photo.previewUrl}
              alt={photo.filename}
              position="absolute"
              inset="0"
              w="full"
              h="full"
              draggable={false}
              onLoad={(e) => {
                const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                const known = sizes.current.get(photo.id);
                sizes.current.set(photo.id, { url: photo.previewUrl!, width, height });
                if (known?.width !== width || known.height !== height) forceRender();
              }}
            />
          )}
          {info &&
            tiles.map((t) => {
              const blob = loader.get(tileUrl(photo.id, info, t, scope.api));
              return (
                blob && (
                  <img
                    key={`${t.level}/${t.col}/${t.row}`}
                    src={blob}
                    alt=""
                    draggable={false}
                    style={{
                      position: 'absolute',
                      left: `${100 * t.left}%`,
                      top: `${100 * t.top}%`,
                      width: `${100 * t.width}%`,
                      height: `${100 * t.height}%`,
                      imageRendering: zoom && zoom.scale > 1 ? 'pixelated' : 'auto',
                    }}
                  />
                )
              );
            })}
          {showFocus && focus && <FocusOverlay view={focus} />}
        </Box>
        {compared && (
          <LoupeCompare
            photos={order.map((id) => seen.current.get(id)!)}
            currentId={id}
            showFocus={showFocus}
            onSelect={setId}
            onOpen={(id) => {
              setComparing(false);
              setId(id);
            }}
          />
        )}
        <WaitSpinner
          position="absolute"
          bottom="3"
          right="3"
          busy={waiting && !compared}
          progress={`${id}/${tilesLoaded}`}
        />
        {!photo.thumbUrl && !photo.previewUrl && (
          <Text position="absolute" inset="0" display="grid" placeItems="center" color="fg.muted">
            {photo.renderStatus === 'failed' ? 'This photo could not be developed.' : 'Developing…'}
          </Text>
        )}
      </Box>

      {showInfo && (
        <FilmRoll items={roll} current={index} onRange={onRollRange} onSelect={(p) => setId(p.id)} badges bare />
      )}
      {showInfo && (
        <HStack
          px="3"
          py="2"
          gap={{ base: '2', md: '4' }}
          flexShrink="0"
          textStyle="sm"
          wrap={{ base: 'wrap', md: 'nowrap' }}
          justify={{ base: 'space-between', md: 'flex-start' }}
        >
          {onChange && (
            <>
              {/* On a phone, the labels under the stars, each under one (as in the filters). */}
              <Stack gap="0" display={narrow ? 'flex' : 'contents'}>
                <HStack gap={{ base: '0', md: '0.5' }} title="Rating (0–5)">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <IconButton
                      key={n}
                      size={BAR_SIZE}
                      variant="ghost"
                      color={n <= photo.rating ? 'orange.300' : 'fg.subtle'}
                      aria-label={`${n} star${n === 1 ? '' : 's'}`}
                      onClick={() => change({ rating: photo.rating === n ? 0 : n })}
                    >
                      <Star fill={n <= photo.rating ? 'currentColor' : 'none'} />
                    </IconButton>
                  ))}
                </HStack>
                {narrow && labels}
              </Stack>
              <HStack gap="1">
                <IconButton
                  size={BAR_SIZE}
                  variant={photo.flag === 'picked' ? 'solid' : 'ghost'}
                  colorPalette="green"
                  color={photo.flag === 'picked' ? undefined : 'fg.muted'}
                  aria-label="Pick (P)"
                  title="Pick (P)"
                  onClick={() => change({ flag: photo.flag === 'picked' ? null : 'picked' })}
                >
                  <Check />
                </IconButton>
                <IconButton
                  size={BAR_SIZE}
                  variant={rejected ? 'solid' : 'ghost'}
                  colorPalette="red"
                  color={rejected ? undefined : 'fg.muted'}
                  aria-label="Reject (X)"
                  title="Reject (X)"
                  onClick={() => change({ flag: rejected ? null : 'rejected' })}
                >
                  <X />
                </IconButton>
              </HStack>
              {!narrow && labels}
            </>
          )}
          <Text color="fg" truncate flex="1" flexBasis={{ base: 'full', md: 'auto' }} order={{ base: -1, md: 0 }}>
            {exifLine(photo)}
          </Text>
          {details && (
            <IconButton
              size={TOUCH_SIZE}
              variant="ghost"
              color="fg.muted"
              aria-label="Scroll to the details"
              title="Scroll to the details"
              onClick={() => below.current?.scrollIntoView({ behavior: 'smooth' })}
            >
              <ChevronDown />
            </IconButton>
          )}
        </HStack>
      )}
      {/* Without its bars: a way back to them, and out (a phone has no Esc). */}
      {!showInfo && (
        <HStack position="absolute" top="2" right="2" gap="1">
          <IconButton
            size={TOUCH_SIZE}
            variant="ghost"
            color="white"
            bg="blackAlpha.600"
            rounded="full"
            _hover={{ bg: 'blackAlpha.800' }}
            aria-label="Show the details (I)"
            title="Show the details (I)"
            onClick={() => setShowInfo(true)}
          >
            <Info />
          </IconButton>
          <IconButton
            size={TOUCH_SIZE}
            variant="ghost"
            color="white"
            bg="blackAlpha.600"
            rounded="full"
            _hover={{ bg: 'blackAlpha.800' }}
            aria-label="Close (Esc)"
            title="Close (Esc)"
            onClick={() => onClose(photo.id)}
          >
            <X />
          </IconButton>
        </HStack>
      )}
    </Flex>
  );
  if (!details) return loupe;
  return (
    <Box position="fixed" inset="0" zIndex="modal" overflowY="auto" overscrollBehavior="contain" bg="bg.panel">
      {loupe}
      {/* A screen high at least, so scrolling to them brings them to the top, however short. */}
      <Box
        ref={below}
        data-loupe-details
        minH="100dvh"
        bg="bg"
        css={{ '& > aside': { width: 'full', borderWidth: 0 } }}
      >
        {details(photo)}
      </Box>
    </Box>
  );
}

/**
 * The full-size image's size before the server says: the preview's shape, scaled to the
 * sensor's long edge (a crop makes it a little smaller; the server's size replaces it).
 */
function estimateSource(photo: Photo, preview: { width: number; height: number } | null) {
  if (!preview) return null;
  const long = Math.max(photo.width ?? 0, photo.height ?? 0);
  const k = long > Math.max(preview.width, preview.height) ? long / Math.max(preview.width, preview.height) : 1;
  return { width: Math.round(preview.width * k), height: Math.round(preview.height * k) };
}

function exifLine(p: Photo) {
  return captureLine({
    focalLength: p.focalLength,
    fNumber: p.fNumber,
    exposureTime: p.exposureTime,
    iso: p.iso,
    takenAt: formatDateTime(p.capturedAt),
    lens: p.lens,
    make: p.cameraMake,
    model: p.cameraModel,
  }).join(' · ');
}
