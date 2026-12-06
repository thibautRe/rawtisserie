/**
 * Changing a share's filters (roadmap 8.18): Settings › Sharing's "See filters" opens the
 * library on them (`EDIT_SHARE_PARAM`); this bar, in the Filters header, says which share
 * it is and saves the filters as they are now into it.
 */
import { Button, HStack, IconButton, Stack, Text } from '@chakra-ui/react';
import { Users, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useShares, useUpdateShare } from '../api/shares.ts';
import { SHARING_PATH } from '../components/ShareDialog.tsx';
import { toaster } from '../components/toaster.tsx';
import { photoCount } from './selectionText.ts';
import { isSortParam } from './sortParams.ts';
import { type LibrarySearch, useEditedShare } from './useLibrarySearch.ts';

/** A query string's filters, comparable whatever their order (the sort left out). */
const filtersOf = (query: string) =>
  [...new URLSearchParams(query)]
    .filter(([k]) => !isSortParam(k))
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('&');

export function ShareFiltersBar({ search }: { search: LibrarySearch }) {
  const [id, stop] = useEditedShare();
  const { data: shares } = useShares();
  const update = useUpdateShare();
  const navigate = useNavigate();
  const share = id ? shares?.find((s) => s.id === id) : undefined;
  if (!id || !share) return null;
  const changed = filtersOf(search.search) !== filtersOf(share.query);
  return (
    <Stack gap="1.5" bg="orange.subtle" color="orange.fg" rounded="l2" p="2" data-share-filters>
      <HStack gap="1.5" align="start">
        <Users size={14} />
        <Text flex="1" textStyle="xs">
          The filters of the share <b>{share.name}</b>
          {changed ? ', changed here' : ''}
        </Text>
        <IconButton
          size="2xs"
          variant="ghost"
          color="inherit"
          aria-label="Stop changing the share’s filters"
          title="Stop changing the share’s filters (the library keeps them)"
          onClick={stop}
        >
          <X />
        </IconButton>
      </HStack>
      <HStack gap="1.5" wrap="wrap">
        <Button
          size="2xs"
          colorPalette="orange"
          disabled={!changed}
          loading={update.isPending}
          title={changed ? 'Share what these filters select from now on' : 'The share has these filters'}
          onClick={() =>
            update.mutate(
              { id: share.id, patch: { query: search.search } },
              {
                onSuccess: (saved) =>
                  toaster.create({
                    type: 'success',
                    title: `${share.name} now shares ${photoCount(saved.photos)}`,
                    duration: 3000,
                  }),
                onError: (err) =>
                  toaster.create({ type: 'error', title: 'Could not change the share', description: err.message }),
              },
            )
          }
        >
          Update the share’s filters
        </Button>
        <Button size="2xs" variant="ghost" color="inherit" onClick={() => navigate(SHARING_PATH)}>
          Back to sharing
        </Button>
      </HStack>
    </Stack>
  );
}
