import { useSyncExternalStore } from 'react';

/**
 * Phones (roadmap 10.1): narrower than Chakra's `md` breakpoint (48em, 768 px). Below it
 * the library's side panels become drawers, a tap opens the loupe rather than selecting,
 * and the developer puts its controls below the image (10.2). Layout alone goes in responsive style props;
 * this is for what changes behaviour or structure.
 */
export const NARROW_QUERY = '(max-width: 47.99em)';

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(NARROW_QUERY).matches);
}

/**
 * A phone held sideways: wider than `md`, but too short for the developer's side panels
 * (roadmap 10.2). Not narrow, so the library keeps its wide layout.
 */
export const SHORT_QUERY = '(max-height: 29.99em) and (orientation: landscape)';

const subscribeShort = (onChange: () => void) => {
  const query = window.matchMedia(SHORT_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

/**
 * The developer's layout on phones (roadmap 10.2): `portrait`, the image above the
 * controls; `landscape`, beside them; null for the wide layout, panels on both sides.
 */
export type PhoneLayout = 'portrait' | 'landscape' | null;

export function usePhoneLayout(): PhoneLayout {
  const narrow = useNarrow();
  const short = useSyncExternalStore(subscribeShort, () => window.matchMedia(SHORT_QUERY).matches);
  return narrow ? 'portrait' : short ? 'landscape' : null;
}
