/**
 * The loupe's photos side by side (C, up to `MAX_COMPARE`): each at fit, in the columns
 * that show them largest, its badges and name under it. The current one is outlined: the
 * loupe's keys rate, flag and label it, and arrows move it. A click makes a photo the
 * current one; a double click shows it alone. With `showFocus` (F), each shows where it's
 * in focus, as the loupe does.
 */
import { Box, Grid, Text } from '@chakra-ui/react';
import type { Photo } from '@rawtisserie/api';
import { useState } from 'react';
import { useZoomInfo } from '../api/hooks.ts';
import { FocusOverlay } from '../components/FocusOverlay.tsx';
import { WaitSpinner } from '../components/WaitSpinner.tsx';
import { useFocusView } from '../lib/focusOverlay.ts';
import { useElementSize } from '../lib/useElementSize.ts';
import { PhotoBadges } from './PhotoBadges.tsx';
import { compareColumns } from './loupe.ts';
import { CARD_FOOTER } from './photoCardCss.ts';

const GAP = 8;
const PADDING = 8;

export function LoupeCompare({
  photos,
  currentId,
  showFocus,
  onSelect,
  onOpen,
}: {
  photos: Photo[];
  currentId: string;
  showFocus: boolean;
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
    <Box ref={box} position="absolute" inset="0" bg="canvas" data-loupe-compare>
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
              <CompareImage photo={p} showFocus={showFocus} />
              {/* The photos on the loupe's middle grey, their names and badges on a strip. */}
              <Box position="relative" color="whiteAlpha.600" bg="bg.panel">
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

/** A photo at fit in its tile, in a box of its shape: the focus overlay goes over it exactly. */
function CompareImage({ photo, showFocus }: { photo: Photo; showFocus: boolean }) {
  const [area, size] = useElementSize<HTMLDivElement>();
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const zoomInfo = useZoomInfo(photo, showFocus);
  const info = zoomInfo.data;
  const level = info?.levels[0];
  const focus = useFocusView(
    showFocus ? (info?.focus?.map ?? null) : null,
    info?.focus && level
      ? { mapping: info.focus.mapping, width: level.width, height: level.height, key: `${photo.id}/${info.key}` }
      : null,
  );
  // The full image's shape once the server says (the focus map is laid on it), the preview's until then.
  const shape = level ?? natural;
  const k = shape && size.width ? Math.min(size.width / shape.width, size.height / shape.height) : 0;
  const src = photo.previewUrl ?? photo.thumbUrl;
  return (
    <Box ref={area} flex="1" minH="0" m="1" position="relative" opacity={photo.flag === 'rejected' ? 0.35 : 1}>
      {src && (
        <Box
          position="absolute"
          left="50%"
          top="50%"
          transform="translate(-50%, -50%)"
          style={{ width: shape ? shape.width * k : 0, height: shape ? shape.height * k : 0 }}
        >
          <img
            src={src}
            alt=""
            draggable={false}
            style={{ width: '100%', height: '100%', display: 'block' }}
            onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
          />
          {showFocus && focus && <FocusOverlay view={focus} />}
        </Box>
      )}
      <WaitSpinner
        position="absolute"
        bottom="1"
        right="1"
        busy={showFocus && (zoomInfo.isPending || (!!info?.focus && !focus))}
      />
    </Box>
  );
}
