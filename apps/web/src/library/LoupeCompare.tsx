/**
 * The loupe's photos side by side (C, up to `MAX_COMPARE`): each at fit, in the columns
 * that show them largest, its badges and name under it. The current one is outlined: the
 * loupe's keys rate, flag and label it, and arrows move it. A click makes a photo the
 * current one; a double click shows it alone.
 */
import { Box, Grid, Image, Text } from '@chakra-ui/react';
import type { Photo } from '@rawtisserie/api';
import { useElementSize } from '../lib/useElementSize.ts';
import { PhotoBadges } from './PhotoBadges.tsx';
import { compareColumns } from './loupe.ts';
import { CARD_FOOTER } from './photoCardCss.ts';

const GAP = 8;
const PADDING = 8;

export function LoupeCompare({
  photos,
  currentId,
  onSelect,
  onOpen,
}: {
  photos: Photo[];
  currentId: string;
  onSelect: (id: string) => void;
  /** Show this one alone (leaving the comparison). */
  onOpen: (id: string) => void;
}) {
  const [box, size] = useElementSize<HTMLDivElement>();
  const columns = compareColumns(photos.length, size.width - 2 * PADDING, size.height - 2 * PADDING, {
    gap: GAP,
    footer: CARD_FOOTER,
  });
  const rows = Math.ceil(photos.length / columns);
  return (
    <Box ref={box} position="absolute" inset="0" bg="black" data-loupe-compare>
      <Grid
        h="full"
        p={`${PADDING}px`}
        gap={`${GAP}px`}
        templateColumns={`repeat(${columns}, minmax(0, 1fr))`}
        templateRows={`repeat(${rows}, minmax(0, 1fr))`}
      >
        {photos.map((p) => {
          const current = p.id === currentId;
          return (
            <Box
              key={p.id}
              as="button"
              data-compare-id={p.id}
              aria-current={current || undefined}
              aria-label={p.filename}
              display="flex"
              flexDirection="column"
              minH="0"
              bg="whiteAlpha.100"
              borderRadius="sm"
              overflow="hidden"
              cursor="pointer"
              outline="2px solid"
              outlineColor={current ? 'orange.solid' : 'transparent'}
              outlineOffset="-2px"
              _hover={current ? undefined : { outlineColor: 'whiteAlpha.600' }}
              onClick={() => onSelect(p.id)}
              onDoubleClick={() => onOpen(p.id)}
            >
              <Box flex="1" minH="0" position="relative" opacity={p.flag === 'rejected' ? 0.35 : 1}>
                {(p.previewUrl ?? p.thumbUrl) && (
                  <Image
                    src={p.previewUrl ?? p.thumbUrl!}
                    alt=""
                    position="absolute"
                    inset="1"
                    w="calc(100% - 8px)"
                    h="calc(100% - 8px)"
                    objectFit="contain"
                    draggable={false}
                  />
                )}
              </Box>
              <Box position="relative" color="whiteAlpha.600">
                <PhotoBadges photo={p} dark />
                {/* The name at the side, the badges centred as in the grid. */}
                <Text
                  position="absolute"
                  left="2"
                  top="0"
                  lineHeight={`${CARD_FOOTER}px`}
                  textStyle="2xs"
                  maxW="30%"
                  truncate
                  hideBelow="md"
                >
                  {p.filename}
                </Text>
              </Box>
            </Box>
          );
        })}
      </Grid>
    </Box>
  );
}
