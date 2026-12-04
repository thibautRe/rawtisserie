import type { SystemStyleObject } from '@chakra-ui/react';

/** The grid's gap, in px. */
export const GRID_GAP = 8;

/** The height of a card's footer, under its square (`PhotoBadges`), in px. */
export const CARD_FOOTER = 22;
/** The same in the film roll (`data-size="sm"`). */
export const ROLL_FOOTER = 14;

/** The box behind a photo, highlighted with its other versions on hover. */
export const GROUP_BOX_CLASS = 'photo-group-box';

/**
 * The library grid's cards (`PhotoCard`, and its placeholders), as one global stylesheet
 * (`theme.ts`): cards mount by the row as the grid scrolls, and with style props each of
 * their elements would resolve its styles as it mounts, which is most of what scrolling
 * costs. Their state is in data attributes.
 */
export const PHOTO_CARD_CSS: Record<string, SystemStyleObject> = {
  // As tall as a card: a square, and the footer.
  '.photo-placeholder': {
    bg: 'bg.panel',
    borderRadius: 'md',
    pb: `${CARD_FOOTER}px`,
    '&::before': { content: '""', display: 'block', aspectRatio: '1' },
  },
  // A square for the photo (either orientation takes the same room), and a footer under
  // it for its badges: `cell + CARD_FOOTER` tall in a `cell` wide column (`PhotoGrid`).
  '.photo-card': {
    position: 'relative',
    cursor: 'pointer',
    userSelect: 'none',
    // A long press selects (phones): no image menu (iOS) or tap highlight over it.
    WebkitTouchCallout: 'none',
    WebkitTapHighlightColor: 'transparent',
    // The hovered photo's box: highlighted at once (no transition on the way in), fading
    // back with the box's own transition.
    [`&:hover > .${GROUP_BOX_CLASS}`]: { bg: 'bg.emphasized', transition: 'none' },
  },
  // The box shared by the photo's versions, across the gap to the next one.
  [`.${GROUP_BOX_CLASS}`]: {
    position: 'absolute',
    inset: '0',
    bg: 'bg.panel',
    transition: 'background-color 0.2s',
    borderRadius: 'md',
    '[data-join-left] > &': { borderLeftRadius: '0' },
    '[data-join-right] > &': { borderRightRadius: '0', right: `-${GRID_GAP}px` },
  },
  '.photo-card-frame': {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 'md',
    borderWidth: '2px',
    borderColor: 'transparent',
    overflow: 'hidden',
    '[data-focused] > &': { borderColor: 'fg.subtle' },
    '[data-selected] > &': { bg: 'bg.emphasized', borderColor: 'orange.solid' },
    // The photo the keyboard moves from: a brighter ring inside the selection's border.
    '[data-selected][data-focused] > &': { boxShadow: 'inset 0 0 0 2px var(--chakra-colors-orange-fg)' },
  },
  '.photo-card-image': { position: 'relative', aspectRatio: '1' },
  '.photo-card-thumb': {
    position: 'absolute',
    inset: '2',
    bottom: '1',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    '[data-rejected] &': { opacity: 0.35 },
    '& > img': { maxW: 'full', maxH: 'full', objectFit: 'contain', boxShadow: 'md' },
  },
  // A photo's rating, flag, label (`PhotoBadges`), centred in a footer under its square,
  // on the card's background: in the grid's cards and the film roll (`data-size="sm"`,
  // `data-dark` on the loupe's black).
  '.photo-badges': {
    h: `${CARD_FOOTER}px`,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    px: '2',
    gap: '1.5',
    color: 'fg.muted',
    pointerEvents: 'none',
    '& > .stars': { display: 'flex', color: 'orange.fg' },
    '& > .rejected': { color: 'fg.error' },
    '& > .edited': {
      display: 'inline-flex',
      alignItems: 'center',
      px: '1',
      minH: '4',
      borderRadius: 'l2',
      textStyle: '2xs',
      fontWeight: 'medium',
      whiteSpace: 'nowrap',
      bg: 'bg.emphasized',
    },
    '& > .label': { w: '2.5', h: '2.5', borderRadius: 'full', flexShrink: 0 },
    '&[data-size=sm]': { h: `${ROLL_FOOTER}px`, px: '1', gap: '1' },
    '&[data-size=sm] > .label': { w: '1.5', h: '1.5' },
    '&[data-align=start]': { justifyContent: 'flex-start', px: '0', h: '4' },
    '&[data-dark]': { color: 'whiteAlpha.800' },
    '&[data-dark] > .stars': { color: 'orange.300' },
    '&[data-dark] > .rejected': { color: 'red.400' },
  },
};
