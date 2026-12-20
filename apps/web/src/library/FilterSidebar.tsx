import {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  Center,
  Circle,
  HStack,
  IconButton,
  Input,
  Popover,
  Portal,
  SegmentGroup,
  Stack,
  Text,
} from '@chakra-ui/react';
import { Check, ChevronDown, ChevronRight, FolderPlus, Plus, Signpost, Star, StarOff, X } from 'lucide-react';
import { type MouseEvent, memo, useEffect, useMemo, useRef, useState } from 'react';
import { useCollections, useFacets } from '../api/hooks.ts';
import { collectionPath, displayCollection } from '../lib/collections.ts';
import { SECTION_KEYS, activeFilters, hasAny, removeKeys } from './activeFilters.ts';
import { COLOR_LABELS, FORMAT_GROUPS, type FacetValue, type ImportFacet } from '@rawtisserie/api';
import { formatAgo, formatDateTime } from '../lib/format.ts';
import { TagTree, useTagManagement } from './TagTree.tsx';
import { CollectionFilter, useNewCollection } from './CollectionFilter.tsx';
import { FilterPresetMenu } from './FilterPresetMenu.tsx';
import { formatTree, groupState, toggleFormat, toggleGroup } from './formatFilter.ts';
import { BLOCKS_PROPS, PanelBlock } from './PanelBlock.tsx';
import { RATINGS, clickRating, ratingAtLeast, ratingRange, ratingSet, setRatings } from './tagFilter.ts';
import { useLibraryScope } from '../lib/libraryScope.tsx';
import { useLibraryAccess } from '../lib/libraryAccess.tsx';
import { ShareFiltersBar } from './ShareFiltersBar.tsx';
import { TagRedirects } from './TagRedirects.tsx';
import { sortAsImport } from './sortParams.ts';
import { type LibrarySearch, useEditedShare, usePendingSearch } from './useLibrarySearch.ts';

function FacetList({ name, values, search }: { name: string; values: FacetValue[]; search: LibrarySearch }) {
  const selected = search.params.getAll(name);
  // Keep selected values visible even if the other filters leave no match.
  const all = [
    ...values,
    ...selected.filter((s) => !values.some((v) => v.value === s)).map((value) => ({ value, count: 0 })),
  ];
  if (!all.length)
    return (
      <Text textStyle="xs" color="fg.subtle">
        Nothing yet
      </Text>
    );
  return (
    <Stack gap="1" maxH="40" overflowY="auto">
      {all.map(({ value, count }) => (
        <Checkbox.Root
          key={value}
          size="xs"
          checked={selected.includes(value)}
          onCheckedChange={() => search.toggle(name, value)}
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control />
          <Checkbox.Label flex="1" truncate title={value} textStyle="xs">
            {value}
          </Checkbox.Label>
          <Text textStyle="xs" color="fg.muted" {...NUMERIC}>
            {count}
          </Text>
        </Checkbox.Root>
      ))}
    </Stack>
  );
}

/** The ratings shown (`ratingSet`), and a way to change them that shows the change at once. */
interface Ratings {
  set: number[];
  apply: (change: (params: URLSearchParams) => void) => void;
}

function useRatings(search: LibrarySearch): Ratings {
  // What a change made shows until the filters have it: React Router renders navigations
  // in a transition, and the filter would show the old set in between.
  const [pending, setPending] = useState<number[] | null>(null);
  useEffect(() => setPending(null), [search.search]);
  return {
    set: pending ?? ratingSet(search.params),
    apply: (change) => {
      const next = search.current();
      change(next);
      setPending(ratingSet(next));
      search.edit(change);
    },
  };
}

/** The rating filter's first look: five stars, "at least" one of them (again: any rating). */
function RatingStars({ ratings }: { ratings: Ratings }) {
  const atLeast = ratingAtLeast(ratings.set) ?? 0;
  return (
    <HStack gap="0" role="group" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <IconButton
          key={n}
          aria-label={`At least ${n} stars`}
          title={n === atLeast ? 'Any rating' : `${n} stars and up`}
          size={{ base: 'sm', md: '2xs' }}
          variant="ghost"
          color={n <= atLeast ? 'orange.fg' : 'fg.subtle'}
          onClick={() => ratings.apply((next) => setRatings(next, n === atLeast ? [] : ratingRange(n, 5)))}
        >
          <Star fill={n <= atLeast ? 'currentColor' : 'none'} />
        </IconButton>
      ))}
    </HStack>
  );
}

/**
 * The rating filter in full (roadmap 8.12): a line per rating (unrated, then 1 to 5
 * stars), with how many photos have it under the other filters. A click shows only that
 * rating (again: all), a drag or Shift+click the ratings from the last one clicked,
 * Ctrl/⌘+click adds or removes one; the same from the keyboard with Enter or Space.
 */
function RatingList({ counts, ratings }: { counts: FacetValue<number>[]; ratings: Ratings }) {
  // The last rating clicked: where a Shift+click's range starts.
  const anchor = useRef<number | null>(null);
  // A drag across the lines (once it reaches another one): shown as it goes, applied when it ends.
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const shown = drag ? ratingRange(drag.from, drag.to) : ratings.set;
  const filtering = shown.length > 0;
  const countOf = (n: number) => counts.find((c) => c.value === n)?.count ?? 0;

  const click = (n: number, mods: { toggle: boolean; range: boolean }) => {
    const from = anchor.current;
    ratings.apply((next) => clickRating(next, n, mods, from));
    if (!mods.range) anchor.current = n;
  };
  const ratingAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-rating]');
    return el ? Number(el.dataset.rating) : null;
  };
  const onPointerDown = (e: React.PointerEvent, n: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const mods = { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey };
    let to = n;
    const move = (m: PointerEvent) => {
      const at = ratingAt(m.clientX, m.clientY);
      if (at !== null && at !== to) setDrag({ from: n, to: (to = at) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDrag(null);
      if (to === n) click(n, mods);
      else {
        ratings.apply((next) => setRatings(next, ratingRange(n, to)));
        anchor.current = n;
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <Stack gap="0" css={{ touchAction: 'none' }} role="group" aria-label="Ratings shown">
      {RATINGS.map((n) => {
        const on = shown.includes(n);
        const count = countOf(n);
        const name = n === 0 ? 'No rating' : `${n} ${n === 1 ? 'star' : 'stars'}`;
        // Left out by the filter: dimmer.
        const color = on ? 'orange.fg' : filtering ? 'fg.subtle' : 'fg.muted';
        return (
          <HStack
            key={n}
            as="button"
            data-rating={n}
            aria-label={name}
            aria-pressed={on}
            title={`${name}: ${count} · click: only these · drag or Shift: a range · Ctrl/⌘: add or remove`}
            gap="1"
            px="1.5"
            py={{ base: '1.5', md: '0.5' }}
            borderRadius="l1"
            cursor="pointer"
            color={color}
            bg={on ? 'orange.subtle' : undefined}
            _hover={{ bg: on ? 'orange.subtle' : 'bg.muted', color: on ? 'orange.fg' : 'fg' }}
            _focusVisible={{ outline: '2px solid', outlineColor: 'orange.focusRing' }}
            onPointerDown={(e: React.PointerEvent) => onPointerDown(e, n)}
            // Pointers are handled above; a click without one comes from the keyboard.
            onClick={(e: React.MouseEvent) => e.detail === 0 && click(n, { toggle: false, range: false })}
            onKeyDown={(e: React.KeyboardEvent) => {
              if ((e.key !== 'Enter' && e.key !== ' ') || !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
              e.preventDefault();
              click(n, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
            }}
          >
            {n === 0 ? (
              <>
                <StarOff size={12} aria-hidden />
                <Text textStyle="xs">No rating</Text>
              </>
            ) : (
              <HStack gap="0.5" aria-hidden>
                {[1, 2, 3, 4, 5].map((s) => (
                  <Star key={s} size={12} fill={s <= n ? 'currentColor' : 'none'} opacity={s <= n ? 1 : 0.5} />
                ))}
              </HStack>
            )}
            <Text textStyle="xs" ms="auto" {...NUMERIC} fontWeight={on ? 'semibold' : undefined}>
              {count}
            </Text>
          </HStack>
        );
      })}
    </Stack>
  );
}

/** The file format filter: RAW and Image, each with its formats (`formatFilter.ts`). */
function FormatFilter({ values, search }: { values: FacetValue[]; search: LibrarySearch }) {
  const picked = search.params.getAll('format');
  const trees = formatTree(values, picked);
  if (!trees.length)
    return (
      <Text textStyle="xs" color="fg.subtle">
        Nothing yet
      </Text>
    );
  const row = (
    key: string,
    label: string,
    count: number,
    checked: boolean | 'indeterminate',
    onChange: () => void,
    depth: number,
  ) => (
    <Checkbox.Root key={key} size="xs" ps={`${depth * 18}px`} checked={checked} onCheckedChange={onChange}>
      <Checkbox.HiddenInput />
      <Checkbox.Control />
      <Checkbox.Label flex="1" truncate textStyle="xs">
        {label}
      </Checkbox.Label>
      <Text textStyle="xs" color="fg.muted" {...NUMERIC}>
        {count}
      </Text>
    </Checkbox.Root>
  );
  return (
    <Stack gap="1" role="group" aria-label="File format">
      {trees.flatMap((tree) => {
        const groupOn = picked.includes(tree.group);
        return [
          row(
            tree.group,
            FORMAT_GROUPS[tree.group],
            tree.count,
            groupState(tree, picked),
            () => search.setAll('format', toggleGroup(tree, picked)),
            0,
          ),
          ...tree.formats.map((f) =>
            row(
              f.value,
              f.value,
              f.count,
              groupOn || picked.includes(f.value),
              () => search.setAll('format', toggleFormat(tree, f.value, picked)),
              1,
            ),
          ),
        ];
      })}
    </Stack>
  );
}

/** Recent imports shown before "Show more". */
const IMPORTS_SHOWN = 5;

/**
 * The imports, newest first, to show some of them (the files an upload or a transfer
 * brought). A click shows one (again: the whole library), Ctrl/⌘-click adds or removes
 * one, Shift-click shows those between the last one clicked and this one (an import
 * that went in several goes). Showing imports sorts them as shot (`IMPORT_SORT`).
 */
function ImportList({ imports, search }: { imports: ImportFacet[]; search: LibrarySearch }) {
  const selected = search.params.getAll('import');
  const [more, setMore] = useState(false);
  const anchor = useRef<string | null>(null);
  // The ones shown stay listed, even when they aren't among them (still starting, or old).
  const missing = selected.filter((id) => !imports.some((i) => i.value === id));
  const all = [
    ...missing.map((value) => ({ value, count: 0, importedAt: null, source: null, agent: null })),
    ...imports,
  ];
  if (!all.length)
    return (
      <Text textStyle="xs" color="fg.subtle">
        Nothing yet
      </Text>
    );
  const shown = more ? all : all.filter((i, n) => n < IMPORTS_SHOWN || selected.includes(i.value));
  /** Shows the imports `choose` gives from those shown now (none: every import), sorted as shot when there are some. */
  const show = (choose: (current: string[]) => string[]) =>
    search.edit((next) => {
      const ids = choose(next.getAll('import'));
      next.delete('import');
      for (const v of ids) next.append('import', v);
      if (ids.length) sortAsImport(next);
    });
  const pick = (e: MouseEvent, id: string) => {
    const from = all.findIndex((i) => i.value === (anchor.current ?? selected[0]));
    if (e.shiftKey && from >= 0) {
      const to = all.findIndex((i) => i.value === id);
      const [a, b] = from < to ? [from, to] : [to, from];
      show(() => all.slice(a, b + 1).map((i) => i.value));
      return;
    }
    anchor.current = id;
    if (e.ctrlKey || e.metaKey) show((now) => (now.includes(id) ? now.filter((v) => v !== id) : [...now, id]));
    else show(() => (selected.length === 1 && selected[0] === id ? [] : [id]));
  };
  return (
    <Stack gap="0.5">
      {shown.map((i) => {
        const active = selected.includes(i.value);
        return (
          <HStack
            as="button"
            key={i.value}
            aria-pressed={active}
            data-import={i.value}
            onClick={(e) => pick(e, i.value)}
            // Shift-click selects a range, not the text.
            onMouseDown={(e) => e.shiftKey && e.preventDefault()}
            title={i.importedAt ? `Imported ${formatDateTime(i.importedAt)}` : undefined}
            justify="space-between"
            gap="2"
            px="2"
            py="1"
            mx="-2"
            borderRadius="sm"
            textAlign="start"
            textStyle="xs"
            bg={active ? 'bg.emphasized' : undefined}
            _hover={{ bg: active ? 'bg.emphasized' : 'bg.muted' }}
            focusRing="outside"
          >
            <Stack gap="0" minW="0">
              <Text truncate fontWeight={active ? 'semibold' : undefined}>
                {i.importedAt ? formatAgo(i.importedAt) : 'This import'}
              </Text>
              {(i.source || i.agent) && (
                <Text truncate color="fg.muted">
                  {i.source ? `from ${i.source}` : `by ${i.agent}`}
                </Text>
              )}
            </Stack>
            <Text color="fg.muted" {...NUMERIC}>
              {i.count || ''}
            </Text>
          </HStack>
        );
      })}
      {all.length > IMPORTS_SHOWN && (
        <Button size="2xs" variant="ghost" color="fg.muted" alignSelf="start" px="1" onClick={() => setMore((m) => !m)}>
          {more ? 'Show fewer' : `Show ${all.length - IMPORTS_SHOWN} more`}
        </Button>
      )}
    </Stack>
  );
}

function RangeInputs({
  search,
  min,
  max,
  placeholder,
}: {
  search: LibrarySearch;
  min: string;
  max: string;
  placeholder: [unknown, unknown];
}) {
  return (
    <HStack gap="1.5" flex="1">
      <Input
        size="xs"
        type="number"
        {...NUMERIC}
        {...NO_SPINNER}
        placeholder={placeholder[0] != null ? String(placeholder[0]) : 'min'}
        value={search.params.get(min) ?? ''}
        onChange={(e) => search.set(min, e.target.value)}
      />
      <Text color="fg.muted">–</Text>
      <Input
        size="xs"
        type="number"
        {...NUMERIC}
        {...NO_SPINNER}
        placeholder={placeholder[1] != null ? String(placeholder[1]) : 'max'}
        value={search.params.get(max) ?? ''}
        onChange={(e) => search.set(max, e.target.value)}
      />
    </HStack>
  );
}

/** Counts, dates and measurements: the numeric font. */
const NUMERIC = { fontFamily: 'numeric', fontVariantNumeric: 'tabular-nums' } as const;

/** Numbers typed, without the browser's spin buttons: dark blocks in a field this small. */
const NO_SPINNER = {
  css: {
    MozAppearance: 'textfield',
    '&::-webkit-inner-spin-button, &::-webkit-outer-spin-button': { WebkitAppearance: 'none', margin: 0 },
  },
} as const;

export const LABEL_COLORS: Record<string, string> = {
  red: 'red.500',
  yellow: 'yellow.400',
  green: 'green.500',
  blue: 'blue.500',
  purple: 'purple.500',
};

/** The camera and capture settings filters, folded away by default. */
const TECHNICAL_FILTERS = [
  'camera',
  'lens',
  'isoMin',
  'isoMax',
  'focalMin',
  'focalMax',
  'apertureMin',
  'apertureMax',
  'format',
];
const TECHNICAL_OPEN_KEY = 'library.filters.technicalOpen';
const IMPORTS_OPEN_KEY = 'library.filters.importsOpen';
const RATINGS_OPEN_KEY = 'library.filters.ratingsOpen';

/** The flags shown: any combination, none set meaning all of them. */
const FLAG_FILTERS = [
  { value: 'picked', label: 'Picks', icon: <Check /> },
  { value: 'unflagged', label: 'Unflagged', icon: null },
  { value: 'rejected', label: 'Rejects', icon: <X /> },
] as const;

function FlagFilter({ search }: { search: LibrarySearch }) {
  // Older links' "no rejects".
  const shown = search.params.getAll('flag').flatMap((f) => (f === 'notRejected' ? ['picked', 'unflagged'] : [f]));
  const toggle = (value: string) => {
    const next = shown.includes(value) ? shown.filter((f) => f !== value) : [...shown, value];
    search.setAll('flag', next.length === FLAG_FILTERS.length ? [] : next);
  };
  return (
    <ButtonGroup size={{ base: 'sm', md: 'xs' }} variant="outline" attached w="full">
      {FLAG_FILTERS.map((f) => {
        const on = shown.includes(f.value);
        return (
          <Button
            key={f.value}
            flex="1"
            px="1"
            variant={on ? 'subtle' : 'outline'}
            colorPalette={on ? 'orange' : 'gray'}
            aria-pressed={on}
            title={on ? `Hide ${f.label.toLowerCase()}` : `Show ${f.label.toLowerCase()}`}
            onClick={() => toggle(f.value)}
          >
            {f.icon} {f.label}
          </Button>
        );
      })}
    </ButtonGroup>
  );
}

/** A label left of its control, as the developer's rows. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <HStack gap="2">
      <Text textStyle="xs" color="fg.muted" w="16" flexShrink={0}>
        {label}
      </Text>
      {children}
    </HStack>
  );
}

/** A small title over a list within a block. */
function SubTitle({ children }: { children: React.ReactNode }) {
  return (
    <Text textStyle="2xs" fontWeight="medium" color="fg.muted" pt="1">
      {children}
    </Text>
  );
}

/**
 * How many filters are set, next to a "Filters" title: a button that lists them, each
 * with a button that turns it off, so one far down the sidebar comes off without
 * scrolling to it.
 */
export function FilterCount({ search: committed }: { search: LibrarySearch }) {
  const search = usePendingSearch(committed);
  const count = search.activeFilterCount;
  if (!count) return null;
  return (
    <Popover.Root lazyMount unmountOnExit positioning={{ placement: 'bottom-start' }}>
      <Popover.Trigger asChild>
        <Badge
          as="button"
          size="xs"
          colorPalette="orange"
          gap="0.5"
          pe="0.5"
          cursor="pointer"
          focusRing="outside"
          _hover={{ bg: 'orange.muted' }}
          aria-label={`${count} ${count === 1 ? 'filter' : 'filters'}: show them`}
          title="Show the filters set"
          {...NUMERIC}
        >
          {count}
          <ChevronDown size="0.9em" />
        </Badge>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content w="64" borderWidth="1px">
            <Popover.Body p="2">
              <FilterList search={search} />
            </Popover.Body>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** The filters set (`activeFilters`), each with its button to turn it off, and Clear all. */
function FilterList({ search }: { search: LibrarySearch }) {
  const { data: collections } = useCollections();
  const byId = useMemo(() => new Map((collections ?? []).map((c) => [c.id, c])), [collections]);
  const filters = activeFilters(search.params, (id) =>
    byId.has(id) ? displayCollection(collectionPath(byId, id)) : 'A collection',
  );
  return (
    <Stack gap="1">
      <Stack as="ul" gap="0" aria-label="Filters set" maxH="72" overflowY="auto">
        {filters.map((f) => (
          <HStack as="li" key={f.id} gap="1" ps="2" borderRadius="l1" _hover={{ bg: 'bg.muted' }}>
            <Text textStyle="xs" flex="1" truncate title={f.label}>
              {f.label}
            </Text>
            <IconButton
              size={{ base: 'sm', md: '2xs' }}
              variant="ghost"
              color="fg.muted"
              aria-label={`Remove ${f.label}`}
              title="Remove this filter"
              onClick={() => search.edit(f.remove)}
            >
              <X />
            </IconButton>
          </HStack>
        ))}
      </Stack>
      <Button size="2xs" variant="ghost" alignSelf="end" onClick={search.clear}>
        Clear all
      </Button>
    </Stack>
  );
}

/** A block's "Clear": its filters (`keys`) off, shown while one is set. */
function ClearSection({ search, keys }: { search: LibrarySearch; keys: readonly string[] }) {
  if (!hasAny(search.params, keys)) return null;
  return (
    <Button size="2xs" variant="ghost" color="fg.muted" onClick={() => search.edit(removeKeys(...keys))}>
      Clear
    </Button>
  );
}

/** Clearing every filter, and saved filters: on the filters' title line (the phone's drawer's header). */
export function FilterActions({ search: committed }: { search: LibrarySearch }) {
  const search = usePendingSearch(committed);
  const shared = !!useLibraryScope().share;
  return (
    <HStack gap="0.5">
      {search.activeFilterCount > 0 && (
        <Button size="2xs" variant="ghost" onClick={search.clear}>
          Clear all
        </Button>
      )}
      {/* Saved searches are one's own library's. */}
      {!shared && <FilterPresetMenu search={search} />}
    </HStack>
  );
}

/**
 * The filters, in blocks. The first, "Filters" with the count and `FilterActions`, stays
 * at the top as the rest scrolls. `title: false` leaves that line out, for a container
 * whose own header shows them (the phone's drawer).
 */
export const FilterSidebar = memo(function FilterSidebar({
  search,
  title = true,
}: {
  search: LibrarySearch;
  title?: boolean;
}) {
  // A click shows at once, before the library has rendered for it; once it has, the
  // blocks aren't rendered again for the same filters.
  return <FilterBlocks search={usePendingSearch(search)} title={title} />;
});

const FilterBlocks = memo(function FilterBlocks({ search, title }: { search: LibrarySearch; title: boolean }) {
  const { data: facets } = useFacets(search.search);
  const p = search.params;
  const technicalFilters = TECHNICAL_FILTERS.filter((k) => p.has(k)).length;
  // "Show only these" (the info panel, several photos selected): versions by id.
  const chosen = p.getAll('id').length;
  // Open when it was left open, or when one of its filters is set (a shared link).
  const [technicalOpen, setTechnicalOpen] = useState(
    () => localStorage.getItem(TECHNICAL_OPEN_KEY) === '1' || technicalFilters > 0,
  );
  useEffect(() => localStorage.setItem(TECHNICAL_OPEN_KEY, technicalOpen ? '1' : '0'), [technicalOpen]);
  // Open when it was left open; showing an import opens it too.
  const [importsOpen, setImportsOpen] = useState(() => localStorage.getItem(IMPORTS_OPEN_KEY) === '1');
  useEffect(() => localStorage.setItem(IMPORTS_OPEN_KEY, importsOpen ? '1' : '0'), [importsOpen]);
  const shownImports = p.getAll('import').length;
  useEffect(() => {
    if (shownImports) setImportsOpen(true);
  }, [shownImports]);
  const ratings = useRatings(search);
  // Every rating: open when it was left open, or for a filter the stars can't show.
  const [ratingsOpen, setRatingsOpen] = useState(() => localStorage.getItem(RATINGS_OPEN_KEY) === '1');
  useEffect(() => localStorage.setItem(RATINGS_OPEN_KEY, ratingsOpen ? '1' : '0'), [ratingsOpen]);
  const plainRating = ratingAtLeast(ratings.set) !== null;
  useEffect(() => {
    if (!plainRating) setRatingsOpen(true);
  }, [plainRating]);
  const r = facets?.ranges;
  // A share's library (roadmap 8.18): its collections and tags the owner's to change, its imports not shown.
  const shared = !!useLibraryScope().share;
  const { edit: canEdit, metadata } = useLibraryAccess();
  // A share's filters being changed (Settings › Sharing's "See filters"), in one's own library.
  const [editedShare] = useEditedShare();
  const editingShare = !shared && !!editedShare;
  const newCollection = useNewCollection();
  const manageTags = useTagManagement(search, canEdit);
  const [redirectsOpen, setRedirectsOpen] = useState(false);

  return (
    <Stack as="aside" {...BLOCKS_PROPS} pt={title ? '0' : undefined} w="64" flexShrink={0} borderRightWidth="1px">
      {(title || chosen > 0 || editingShare) && (
        <PanelBlock
          title={title ? 'Filters' : undefined}
          badge={<FilterCount search={search} />}
          actions={<FilterActions search={search} />}
          sticky
        >
          {editingShare && <ShareFiltersBar search={search} />}
          {chosen > 0 && (
            <HStack gap="1" textStyle="xs" bg="orange.subtle" color="orange.fg" rounded="l2" ps="2" pe="0.5" py="0.5">
              <Text flex="1">Only {chosen === 1 ? '1 chosen photo' : `${chosen} chosen photos`}</Text>
              <IconButton
                size="2xs"
                variant="ghost"
                color="inherit"
                aria-label="Show all photos again"
                title="Show all photos again (the other filters stay)"
                onClick={() => search.setAll('id', [])}
              >
                <X />
              </IconButton>
            </HStack>
          )}
        </PanelBlock>
      )}

      {metadata && (
        <PanelBlock
          title="Collections"
          actions={
            <HStack gap="0.5">
              <ClearSection search={search} keys={SECTION_KEYS.collections} />
              {canEdit && (
                <IconButton
                  size="2xs"
                  variant="ghost"
                  color="fg.muted"
                  aria-label="New collection"
                  title="New collection"
                  onClick={() => newCollection.open(null)}
                >
                  <FolderPlus />
                </IconButton>
              )}
            </HStack>
          }
        >
          <CollectionFilter
            counts={facets?.collections ?? []}
            search={search}
            naming={canEdit ? newCollection : null}
          />
          {newCollection.dialog}
        </PanelBlock>
      )}

      {metadata && (
        <PanelBlock title="Label" actions={<ClearSection search={search} keys={SECTION_KEYS.label} />}>
          <HStack gap="0" justify="space-between">
            <RatingStars ratings={ratings} />
            <IconButton
              aria-label="Every rating"
              title={ratingsOpen ? 'Hide every rating' : 'Every rating, with counts: unrated, ranges, any set'}
              aria-expanded={ratingsOpen}
              size={{ base: 'sm', md: '2xs' }}
              variant="ghost"
              color="fg.muted"
              onClick={() => setRatingsOpen((o) => !o)}
            >
              {ratingsOpen ? <ChevronDown /> : <ChevronRight />}
            </IconButton>
          </HStack>
          {ratingsOpen && <RatingList counts={facets?.ratings ?? []} ratings={ratings} />}
          {/* Each in a slot as wide as a star's button, so they line up under the stars. */}
          <HStack gap="0">
            {COLOR_LABELS.map((c) => {
              const active = p.getAll('colorLabel').includes(c);
              return (
                <Center
                  key={c}
                  as="button"
                  boxSize={{ base: '9', md: '6' }}
                  borderRadius="l2"
                  aria-label={`${c} label`}
                  aria-pressed={active}
                  onClick={() => search.toggle('colorLabel', c)}
                >
                  <Circle
                    size={{ base: '6', md: '4' }}
                    bg={LABEL_COLORS[c]}
                    opacity={active ? 1 : 0.35}
                    outline={active ? '2px solid' : 'none'}
                    outlineColor="fg"
                    outlineOffset="1px"
                  />
                </Center>
              );
            })}
          </HStack>
          <FlagFilter search={search} />
        </PanelBlock>
      )}

      <PanelBlock
        title="Edited"
        actions={
          <SegmentGroup.Root
            size="xs"
            w="40"
            value={p.get('edited') ?? 'any'}
            onValueChange={(e) => search.set('edited', e.value === 'any' ? null : e.value)}
          >
            <SegmentGroup.Indicator />
            <SegmentGroup.Items
              flex="1"
              items={[
                { value: 'any', label: 'Any' },
                { value: 'true', label: 'Yes' },
                { value: 'false', label: 'No' },
              ]}
            />
          </SegmentGroup.Root>
        }
      />

      <PanelBlock title="Date taken">
        <Row label="From">
          <Input
            size="xs"
            type="date"
            {...NUMERIC}
            value={p.get('from') ?? ''}
            onChange={(e) => search.set('from', e.target.value)}
          />
        </Row>
        <Row label="To">
          <Input
            size="xs"
            type="date"
            {...NUMERIC}
            value={p.get('to')?.slice(0, 10) ?? ''}
            onChange={(e) => search.set('to', e.target.value && `${e.target.value}T23:59:59`)}
          />
        </Row>
      </PanelBlock>

      {metadata && (
        <PanelBlock
          title="Tags"
          actions={
            <HStack gap="0.5">
              <ClearSection search={search} keys={SECTION_KEYS.tags} />
              {canEdit && (
                <IconButton
                  size="2xs"
                  variant="ghost"
                  color="fg.muted"
                  aria-label="New tag"
                  title="New tag"
                  onClick={() => manageTags.edit({ parent: null })}
                >
                  <Plus />
                </IconButton>
              )}
              {canEdit && (
                <IconButton
                  size="2xs"
                  variant="ghost"
                  color="fg.muted"
                  aria-label="Tag redirects"
                  title="Tag redirects: old names arriving from files or other instances"
                  onClick={() => setRedirectsOpen(true)}
                >
                  <Signpost />
                </IconButton>
              )}
            </HStack>
          }
        >
          <TagTree
            values={facets?.tags ?? []}
            untagged={facets?.ranges.untagged ?? 0}
            search={search}
            manage={canEdit ? manageTags : null}
          />
          {manageTags.dialogs}
          <TagRedirects open={redirectsOpen} onClose={() => setRedirectsOpen(false)} />
        </PanelBlock>
      )}

      {!shared && (
        <PanelBlock
          title="Recent imports"
          badge={
            shownImports > 0 && (
              <Badge size="xs" {...NUMERIC}>
                {shownImports}
              </Badge>
            )
          }
          open={importsOpen}
          onOpenChange={setImportsOpen}
        >
          <ImportList imports={facets?.imports ?? []} search={search} />
        </PanelBlock>
      )}

      <PanelBlock
        title="Technical"
        badge={
          technicalFilters > 0 && (
            <Badge size="xs" {...NUMERIC}>
              {technicalFilters}
            </Badge>
          )
        }
        open={technicalOpen}
        onOpenChange={setTechnicalOpen}
      >
        <SubTitle>Camera</SubTitle>
        <FacetList name="camera" values={facets?.cameras ?? []} search={search} />
        <SubTitle>Lens</SubTitle>
        <FacetList name="lens" values={facets?.lenses ?? []} search={search} />
        <Box h="1" />
        <Row label="ISO">
          <RangeInputs search={search} min="isoMin" max="isoMax" placeholder={[r?.isoMin, r?.isoMax]} />
        </Row>
        <Row label="Focal (mm)">
          <RangeInputs search={search} min="focalMin" max="focalMax" placeholder={[r?.focalMin, r?.focalMax]} />
        </Row>
        <Row label="Aperture">
          <RangeInputs
            search={search}
            min="apertureMin"
            max="apertureMax"
            placeholder={[r?.apertureMin, r?.apertureMax]}
          />
        </Row>
        <SubTitle>File format</SubTitle>
        <FormatFilter values={facets?.formats ?? []} search={search} />
      </PanelBlock>
    </Stack>
  );
});
