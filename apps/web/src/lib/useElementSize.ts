import { useLayoutEffect, useRef, useState } from 'react';

/** A ref to put on an element, and its content box size (whole CSS pixels), kept up to date. */
export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Measured before the first paint too: what's sized from it (the scopes' box) shows at
  // once rather than a frame later, when the observer first reports.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const px = (...names: string[]) => names.reduce((sum, n) => sum + (parseFloat(style.getPropertyValue(n)) || 0), 0);
    const box = el.getBoundingClientRect();
    setSize({
      width: Math.floor(box.width - px('padding-left', 'padding-right', 'border-left-width', 'border-right-width')),
      height: Math.floor(box.height - px('padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width')),
    });
    const ro = new ResizeObserver(([entry]) => {
      const r = entry!.contentRect;
      setSize({ width: Math.floor(r.width), height: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}
