/**
 * The info panel's Shares (roadmap 8.18): the user's shares that show this photo now,
 * each a link to its line in Settings › Sharing. Nothing when it's in none.
 */
import { HStack, Link as ChakraLink, Stack, Text } from '@chakra-ui/react';
import { Link } from 'react-router';
import { useVersionShares } from '../api/shares.ts';
import { SHARING_PATH } from '../components/ShareDialog.tsx';
import { PanelBlock } from './PanelBlock.tsx';
import { audienceText } from './selectionText.ts';

/** The address that opens a share's line in the settings, unfolded. */
export const sharePath = (id: string) => `${SHARING_PATH}?share=${id}`;

export function PhotoShares({ versionId }: { versionId: string }) {
  const { data: shares } = useVersionShares(versionId);
  if (!shares?.length) return null;
  return (
    <PanelBlock title="Shares">
      <Stack gap="1">
        {shares.map((s) => (
          <HStack key={s.id} gap="2" justify="space-between" minW="0" data-photo-share>
            <ChakraLink asChild textStyle="sm" truncate minW="0">
              <Link to={sharePath(s.id)} title="See it in Settings › Sharing">
                {s.name}
              </Link>
            </ChakraLink>
            <Text textStyle="xs" color="fg.muted" flexShrink="0">
              {audienceText(s.accounts, s.links)}
            </Text>
          </HStack>
        ))}
      </Stack>
    </PanelBlock>
  );
}
