import { Box, HStack, Image, Stack, Text } from '@chakra-ui/react';
import type { VersionSummary } from '@rawtisserie/api';
import { versionLabel } from '../lib/format.ts';
import { PhotoBadges } from './PhotoBadges.tsx';

/**
 * A photo's versions, one row each: the thumbnail whole in a square, the version's name,
 * and below it what the grid's card shows (rating, flag, label, edited), from the start.
 * `currentId` is marked and can't be clicked; a click on another calls `onSelect`. The
 * single-photo info panel's Versions block.
 */
export function VersionList({
  versions,
  currentId,
  onSelect,
}: {
  versions: readonly VersionSummary[];
  currentId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <Stack gap="1" data-photo-versions>
      {versions.map((v) => {
        const current = v.id === currentId;
        return (
          <HStack
            key={v.id}
            asChild
            gap="2.5"
            p="1"
            borderRadius="sm"
            textAlign="start"
            bg={current ? 'bg.muted' : undefined}
            _hover={current ? undefined : { bg: 'bg.subtle' }}
            cursor={current ? 'default' : 'pointer'}
          >
            <button type="button" aria-current={current || undefined} disabled={current} onClick={() => onSelect(v.id)}>
              <Box w="12" h="12" flexShrink={0} bg="bg.emphasized" borderRadius="xs" overflow="hidden">
                {v.thumbUrl && <Image src={v.thumbUrl} alt="" w="full" h="full" objectFit="contain" />}
              </Box>
              <Stack gap="0.5" flex="1" minW="0" align="start">
                <Text textStyle="xs" truncate maxW="full" fontWeight={current ? 'semibold' : undefined}>
                  {versionLabel(v)}
                </Text>
                <PhotoBadges photo={v} edited align="start" />
              </Stack>
            </button>
          </HStack>
        );
      })}
    </Stack>
  );
}
