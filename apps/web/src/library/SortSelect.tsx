import { HStack, IconButton, NativeSelect } from '@chakra-ui/react';
import { Shuffle } from 'lucide-react';
import { HEADER_SIZE } from '../lib/headerSize.tsx';
import { LIBRARY_SORTS } from '@rawtisserie/api';
import { useLibraryAccess } from '../lib/libraryAccess.tsx';
import { newSortSeed } from './sortParams.ts';
import type { LibrarySearch } from './useLibrarySearch.ts';

/** The sorts, as the server has them (`LIBRARY_SORTS`). */
const SORTS = LIBRARY_SORTS;
/** Those of a share that hides its photos' ratings (the server sorts by capture time instead). */
const UNRATED_SORTS = SORTS.filter((s) => s.value !== 'ratingDesc');

/**
 * The library's sort, kept with its filters (`sort`; none: newest first). The random
 * sort gets a seed in the address too (`seed`), so its pages, the loupe and the film roll
 * keep one order, and a link shows it; Shuffle picks a new one.
 */
export function SortSelect({ search }: { search: LibrarySearch }) {
  const sorts = useLibraryAccess().metadata ? SORTS : UNRATED_SORTS;
  const asked = search.params.get('sort') ?? 'capturedDesc';
  const sort = sorts.some((s) => s.value === asked) ? asked : 'capturedDesc';
  const choose = (value: string) =>
    search.edit((next) => {
      if (value === 'capturedDesc') next.delete('sort');
      else next.set('sort', value);
      if (value === 'random') next.set('seed', newSortSeed());
      else next.delete('seed');
    });
  return (
    <HStack gap="1" w={{ base: 'full', md: 'auto' }} flexShrink="0">
      <NativeSelect.Root size={HEADER_SIZE} w={{ base: 'full', md: '40' }}>
        <NativeSelect.Field aria-label="Sort" value={sort} onChange={(e) => choose(e.target.value)}>
          {sorts.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      {sort === 'random' && (
        <IconButton
          size={HEADER_SIZE}
          variant="outline"
          aria-label="Shuffle again"
          title="Shuffle again"
          onClick={() => search.set('seed', newSortSeed())}
        >
          <Shuffle />
        </IconButton>
      )}
    </HStack>
  );
}
