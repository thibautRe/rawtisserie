import { Center, type CenterProps, Spinner } from '@chakra-ui/react';
import { useEffect, useState } from 'react';

/** Show the spinner once the image has waited this long. */
export const WAIT_SPINNER_DELAY_MS = 500;

interface Props extends Omit<CenterProps, 'children'> {
  /** Something the image waits for is still to come. */
  busy: boolean;
  /** Restarts the delay when it changes while busy (a new frame, a tile loaded), until shown. */
  progress?: unknown;
}

/**
 * A spinner on a round badge, in a corner of an image that waits for something: a render
 * in the developer, tiles or an overlay in the loupe. It appears after
 * `WAIT_SPINNER_DELAY_MS` without progress, stays until nothing is pending, and fades in
 * and out. Placed by the caller (`position="absolute"` and a corner).
 */
export function WaitSpinner({ busy, progress, title = 'Loading…', ...rest }: Props) {
  const [shown, setShown] = useState(false);
  // Kept while it fades out.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (!busy) return setShown(false);
    if (shown) return;
    const timer = setTimeout(() => {
      setShown(true);
      setMounted(true);
    }, WAIT_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [busy, progress, shown]);
  if (!mounted) return null;
  return (
    <Center
      boxSize="8"
      bg="bg.panel"
      borderRadius="full"
      boxShadow="md"
      pointerEvents="none"
      title={title}
      animationName={shown ? 'fade-in' : 'fade-out'}
      animationDuration="fast"
      animationFillMode="forwards"
      onAnimationEnd={() => !shown && setMounted(false)}
      {...rest}
    >
      <Spinner size="sm" color="orange.solid" />
    </Center>
  );
}
