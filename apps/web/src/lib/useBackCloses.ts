import { useEffect, useRef } from 'react';

/**
 * While `active`, an entry of the browser's history of its own, so that Back calls
 * `close` (phones: the loupe, closed as a page would be). Closed another way, the entry
 * goes too, unless a navigation was pushed over it since. The entry has the page's
 * address and router state: navigations that replace it (the selected photo in the
 * address) keep it, and Back's pop lands on the page as it was.
 *
 * One at a time: a new one taking over before the last one's entry went (a loupe opened
 * again on another photo, or StrictMode's second mount) keeps that entry.
 */
export function useBackCloses(active: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!active) return;
    if (leaving !== undefined) {
      clearTimeout(leaving);
      leaving = undefined;
    } else {
      window.history.pushState(window.history.state, '');
      entry = { idx: (window.history.state as { idx?: unknown } | null)?.idx };
    }
    let popped = false;
    const onPop = () => {
      popped = true;
      entry = null;
      latest.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (popped || !entry) return;
      // The router's index: the same while navigations replace the entry, one more once one pushed over it.
      if ((window.history.state as { idx?: unknown } | null)?.idx !== entry.idx) {
        entry = null;
        return;
      }
      leaving = window.setTimeout(() => {
        leaving = undefined;
        entry = null;
        window.history.back();
      });
    };
  }, [active]);
}

/** The entry pushed, while it's there. */
let entry: { idx: unknown } | null = null;
/** Going back from it, unless another takes it over first. */
let leaving: number | undefined;
