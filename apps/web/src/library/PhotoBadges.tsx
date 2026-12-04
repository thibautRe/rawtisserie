import { Check, Star, X } from 'lucide-react';
import type { Photo } from '@rawtisserie/api';
import { LABEL_COLORS } from './FilterSidebar.tsx';

/** A colour token as its CSS variable (`red.500` → `var(--chakra-colors-red-500)`). */
const colorVar = (token: string) => `var(--chakra-colors-${token.replace('.', '-')})`;

const ICONS = { md: { star: 12, flag: 14 }, sm: { star: 8, flag: 9 } } as const;

/**
 * A photo's rating, flag, colour label (and whether it's edited), centred in a footer
 * under its thumbnail, so a column of photos reads at a glance: the library's grid (`md`)
 * and the film roll (`sm`). Plain elements styled by `PHOTO_CARD_CSS` (`.photo-badges`),
 * as the grid's cards are. Always there (empty with nothing to show): it keeps its room.
 */
export function PhotoBadges({
  photo,
  size = 'md',
  edited = false,
  dark = false,
  align = 'center',
}: {
  photo: Pick<Photo, 'rating' | 'flag' | 'colorLabel' | 'edited'>;
  size?: 'md' | 'sm';
  /** Says so when the photo has edits. */
  edited?: boolean;
  /** On the loupe's black. */
  dark?: boolean;
  /** `start`: from the left, in a line of text (the info panel's versions), not a card's footer. */
  align?: 'center' | 'start';
}) {
  const showEdited = edited && photo.edited;
  const icons = ICONS[size];
  return (
    <div
      className="photo-badges"
      data-size={size}
      data-dark={dark || undefined}
      data-align={align === 'start' ? 'start' : undefined}
    >
      {photo.rating > 0 && (
        <span className="stars" aria-label={`${photo.rating} star${photo.rating > 1 ? 's' : ''}`}>
          {Array.from({ length: photo.rating }, (_, i) => (
            <Star key={i} size={icons.star} fill="currentColor" />
          ))}
        </span>
      )}
      {photo.flag === 'picked' && <Check size={icons.flag} aria-label="Picked" />}
      {photo.flag === 'rejected' && <X className="rejected" size={icons.flag} aria-label="Rejected" />}
      {photo.colorLabel && (
        <span
          className="label"
          aria-label={`${photo.colorLabel} label`}
          style={{ background: colorVar(LABEL_COLORS[photo.colorLabel] ?? 'gray.500') }}
        />
      )}
      {showEdited && <span className="edited">edited</span>}
    </div>
  );
}
