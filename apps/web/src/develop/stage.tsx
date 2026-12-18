import { presentsWithWebgl } from './presentCanvas.ts';
import { Box, Center, Progress, Spinner, Stack, Text } from '@chakra-ui/react';
import { type SensorMapping } from '@rawtisserie/pipeline';
import { ChevronsLeftRight } from 'lucide-react';
import { memo, useRef } from 'react';
import type { Placement } from './protocol.ts';
import type { Frame } from './renderBackend.ts';

/** Where the photo stands while it isn't in yet (the developer shows around it meanwhile). */
export interface PhotoLoading {
  state: 'downloading' | 'decoding';
  /** The download's progress (0 to 1). */
  progress: number;
}

/**
 * Layout of the ISO 12646 assessment mode: the image shrinks, gets a white frame,
 * and is surrounded by a wide neutral grey margin.
 */
export function assessmentLayout(size: { width: number; height: number }, on: boolean) {
  const short = Math.min(size.width, size.height);
  if (!on) return { margin: 16, frameWidth: 0 };
  return { margin: Math.max(32, Math.round(short * 0.06)), frameWidth: Math.max(12, Math.round(short * 0.03)) };
}

/**
 * Where a region render goes over the fitted image (hidden without one). Placed by a
 * transform of a box the size of the image, not by a box of its own: the stage is laid
 * out at fit size and enlarged by the zoom's transform, and a small box's edges are
 * snapped to pixels before that enlarges them, so each region (each zoom step) would
 * sit a pixel or more off, shifted or scaled. Transforms aren't snapped.
 */
export function regionStyle(region: Placement | null, frame: Frame | null): React.CSSProperties {
  if (!region || !frame) return { display: 'none' };
  const { x, y, width, height, frameWidth, frameHeight } = region;
  return {
    position: 'absolute',
    left: 0,
    top: 0,
    width: '100%',
    height: '100%',
    transformOrigin: '0 0',
    transform: `translate(${(100 * x) / frameWidth}%, ${(100 * y) / frameHeight}%) scale(${width / frameWidth}, ${height / frameHeight})`,
    // Rendered at 100 %: larger zoom levels enlarge its pixels. Not where frames are shown
    // tagged P3 through WebGL (Firefox): it shows such a canvas pixelated as sRGB, washed out.
    imageRendering:
      frameWidth >= frame.sourceWidth && !(frame.space === 'displayP3' && presentsWithWebgl()) ? 'pixelated' : 'auto',
  };
}

/** What an image of the comparison shows, over its top corner. */
export function PaneLabel({ children, side = 'left' }: { children: React.ReactNode; side?: 'left' | 'right' }) {
  return (
    <Text
      position="absolute"
      top="3"
      {...(side === 'left' ? { left: '3' } : { right: '3' })}
      maxW="calc(100% - 1.5rem)"
      truncate
      px="2"
      py="0.5"
      borderRadius="sm"
      bg="blackAlpha.700"
      color="white"
      textStyle="xs"
      pointerEvents="none"
    >
      {children}
    </Text>
  );
}

/**
 * The split view's divider (roadmap M5): the compared image shows on its left, the edited
 * one on its right. Across the whole pane, where `split` places it.
 */
export const SplitDivider = memo(function SplitDivider({
  split,
  onChange,
  before,
}: {
  split: number;
  onChange: (split: number) => void;
  /** What the compared image is. */
  before: string;
}) {
  const area = useRef<HTMLDivElement>(null);
  const handlers = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const r = area.current?.getBoundingClientRect();
      if (!r || !e.currentTarget.hasPointerCapture(e.pointerId) || r.width <= 0) return;
      onChange(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    },
    onDoubleClick: () => onChange(0.5),
  };
  return (
    <Box ref={area} position="absolute" inset="0" data-split-divider>
      <Box position="absolute" top="0" bottom="0" w="0" style={{ left: `${split * 100}%` }}>
        <Box
          position="absolute"
          top="0"
          bottom="0"
          left="-1px"
          w="2px"
          bg="white"
          boxShadow="0 0 3px rgba(0, 0, 0, 0.6)"
        />
        <Box
          position="absolute"
          top="0"
          bottom="0"
          left="-6px"
          w="12px"
          cursor="ew-resize"
          pointerEvents="auto"
          touchAction="none"
          title="Drag to move the divider · Double-click to centre it"
          {...handlers}
        />
        <Center
          position="absolute"
          top="50%"
          left="0"
          transform="translate(-50%, -50%)"
          boxSize="7"
          borderRadius="full"
          bg="white"
          color="black"
          boxShadow="md"
          cursor="ew-resize"
          pointerEvents="auto"
          touchAction="none"
          {...handlers}
        >
          <ChevronsLeftRight size={16} />
        </Center>
        <Box position="absolute" top="0" right="0" w="40vw">
          <PaneLabel side="right">{before}</PaneLabel>
        </Box>
        <Box position="absolute" top="0" left="0" w="40vw">
          <PaneLabel>Current</PaneLabel>
        </Box>
      </Box>
    </Box>
  );
});

const LOADING_LABELS: Record<PhotoLoading['state'], string> = {
  downloading: 'Downloading…',
  decoding: 'Decoding…',
};

/**
 * Where the image goes until its first frame: what's being done (the label fades from one
 * to the next) and the download's progress, or a bar that only says it's working.
 */
export function LoadingStatus({ state, progress }: { state: PhotoLoading['state']; progress: number | null }) {
  return (
    <Stack position="absolute" align="center" gap="3" w="48" data-loading={state}>
      <Spinner color="orange.solid" size="lg" />
      <Text key={state} textStyle="sm" color="fg.muted" animationName="fade-in" animationDuration="fast">
        {LOADING_LABELS[state]}
      </Text>
      <Progress.Root value={progress === null ? null : progress * 100} w="full" size="xs" colorPalette="orange">
        <Progress.Track>
          <Progress.Range />
        </Progress.Track>
      </Progress.Root>
    </Stack>
  );
}

/** What a sensor mapping depends on, to tell a new one from the same one sent again. */
export function mappingKey(m: SensorMapping): string {
  const lens = m.lens
    ? `${m.lens.cx},${m.lens.cy},${m.lens.toIndex},${m.lens.scale.length},${m.lens.scale.at(-1)}`
    : '';
  return `${m.width},${m.height},${m.affine.join()},${m.perspective.join()},${lens}`;
}
