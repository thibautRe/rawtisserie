import { Box } from '@chakra-ui/react';
import { useRef, useState } from 'react';
import type { PickArea } from './protocol.ts';

/** A click picks this far around the pointer, in CSS pixels on screen. */
const POINT_RADIUS = 3;
/** Past this many CSS pixels, a press is a drag: a rectangle. */
const DRAG = 4;

/**
 * Picking from the image (a mask's range, colour calibration's neutral area): over the
 * fitted image, in its stage (moved by the zoom), a click picks the few pixels under the
 * pointer and a drag a rectangle, in fractions of the whole frame; Shift held at release
 * asks to `extend` what was picked before. Left-button presses are its own (`data-no-pan`):
 * the middle button still pans and the wheel zooms.
 */
export function PickOverlay({
  onPick,
  zoom = 1,
}: {
  onPick: (area: PickArea, extend: boolean) => void;
  /** How much the stage is enlarged: the rectangle's lines stay as thin on screen. */
  zoom?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const [rect, setRect] = useState<PickArea | null>(null);

  /** The point `(clientX, clientY)` in fractions of the frame, within it. */
  const at = (clientX: number, clientY: number): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return [clamp((clientX - r.left) / r.width), clamp((clientY - r.top) / r.height)];
  };
  const area = (x0: number, y0: number, x1: number, y1: number): PickArea => {
    const [l, t] = at(Math.min(x0, x1), Math.min(y0, y1));
    const [r, b] = at(Math.max(x0, x1), Math.max(y0, y1));
    return [l, t, r, b];
  };
  const dragged = (e: React.PointerEvent, s: { x: number; y: number }) =>
    Math.hypot(e.clientX - s.x, e.clientY - s.y) > DRAG;

  return (
    <Box
      ref={box}
      position="absolute"
      inset="0"
      cursor="crosshair"
      data-no-pan=""
      data-no-zoom=""
      style={{ touchAction: 'none' }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (s?.id !== e.pointerId) return;
        setRect(dragged(e, s) ? area(s.x, s.y, e.clientX, e.clientY) : null);
      }}
      onPointerUp={(e) => {
        const s = start.current;
        if (s?.id !== e.pointerId) return;
        start.current = null;
        setRect(null);
        const r = POINT_RADIUS;
        onPick(
          dragged(e, s)
            ? area(s.x, s.y, e.clientX, e.clientY)
            : area(e.clientX - r, e.clientY - r, e.clientX + r, e.clientY + r),
          e.shiftKey,
        );
      }}
      onPointerCancel={() => {
        start.current = null;
        setRect(null);
      }}
    >
      {rect && (
        <Box
          position="absolute"
          pointerEvents="none"
          borderStyle="dashed"
          borderColor="white"
          style={{
            borderWidth: `${1 / zoom}px`,
            boxShadow: `0 0 0 ${1 / zoom}px rgba(0,0,0,.6)`,
            left: `${rect[0] * 100}%`,
            top: `${rect[1] * 100}%`,
            width: `${(rect[2] - rect[0]) * 100}%`,
            height: `${(rect[3] - rect[1]) * 100}%`,
          }}
        />
      )}
    </Box>
  );
}
