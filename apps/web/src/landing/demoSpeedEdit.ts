/**
 * Speed edit in the landing page's demo: the developer's gesture (`develop/useSpeedEdit.ts`),
 * on the demo's sliders rather than a recipe's instances. A bound key, held or tapped,
 * takes its slider, and the mouse drives it: moving (`SPEED_TRACK_PX` across the slider's
 * range, the pointer never captured) or scrolling (a step a notch). Shift and Ctrl/⌘ are
 * ×10 and ×0.1, as on a slider.
 *
 * Held (`HOLD_MS`, or moved meanwhile), the key's release ends it. Tapped, it goes on until
 * a click, Enter or the same key again; another bound key ends it and goes on with its
 * own. Esc puts the value back. Only while `enabled` (the demo in view, with a mouse), and
 * never while typing. Keep its rules in step with the developer's.
 */
import { useEffect, useRef, useState } from 'react';
import { isTyping } from '../lib/keys.ts';
import {
  type DragAnchor,
  type Extent,
  LINEAR,
  type SliderCurve,
  type SliderRange,
  dragTo,
  modifierFactor,
  nudge,
} from '../develop/slider.ts';
import { HOLD_MS, SPEED_TRACK_PX } from '../develop/useSpeedEdit.ts';
import type { SpeedCode } from './speedKeys.ts';

/** A slider a key drives: where it is now, and how to move it. */
export interface DemoSpeedSlider {
  value: number;
  min: number;
  max: number;
  step: number;
  curve?: SliderCurve;
  set: (value: number) => void;
}

/** What a key does: drive a slider, or run an action (auto-tune) at once. */
export type DemoSpeedTarget = DemoSpeedSlider | { run: () => void };

/** The gesture going on, for the page to show: its key, and whether it's still held. */
export interface DemoSpeedState {
  code: SpeedCode;
  held: boolean;
}

/** Wheel distance (px, a notch is about 100) per step, as the developer's. */
const WHEEL_STEP_PX = 50;

interface Running {
  code: SpeedCode;
  held: boolean;
  changed: boolean;
  downAt: number;
  start: number;
  value: number;
  anchor: DragAnchor;
  wheel: number;
  range: SliderRange;
  extent: Extent;
  curve: SliderCurve;
  unitsPerPixel: number;
}

/**
 * Speed edit over `targets`, read when a key goes down (so it's always the latest values).
 * Returns the gesture going on, if any.
 */
export function useDemoSpeedEdit(
  targets: Partial<Record<SpeedCode, DemoSpeedTarget>>,
  enabled: boolean,
): DemoSpeedState | null {
  const latest = useRef({ targets, enabled });
  latest.current = { targets, enabled };
  const [state, setState] = useState<DemoSpeedState | null>(null);

  useEffect(() => {
    let running: Running | null = null;
    let pointerX: number | null = null;
    const slider = (code: SpeedCode) => {
      const t = latest.current.targets[code];
      return t && 'set' in t ? t : null;
    };
    const set = (r: Running, value: number) => {
      if (value === r.value) return;
      r.value = value;
      r.changed = true;
      slider(r.code)?.set(value);
    };
    const end = () => {
      running = null;
      setState(null);
    };
    const cancel = () => {
      const r = running;
      if (!r) return;
      slider(r.code)?.set(r.start);
      end();
    };
    const start = (code: SpeedCode, at: number) => {
      const t = latest.current.targets[code];
      if (!t) return;
      if ('run' in t) return t.run();
      const curve = t.curve ?? LINEAR;
      const r: Running = {
        code,
        held: true,
        changed: false,
        downAt: at,
        start: t.value,
        value: t.value,
        anchor: null,
        wheel: 0,
        range: { min: t.min, max: t.max, step: t.step, fine: t.step / 10 },
        extent: [t.min, t.max],
        curve,
        unitsPerPixel: (curve.toPosition(t.max) - curve.toPosition(t.min)) / SPEED_TRACK_PX,
      };
      if (pointerX !== null) r.anchor = { position: pointerX * r.unitsPerPixel, value: r.value, factor: 1 };
      running = r;
      setState({ code, held: true });
    };
    const taken = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const bound = (e: KeyboardEvent) =>
      !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code in latest.current.targets
        ? (e.code as SpeedCode)
        : null;

    const down = (e: KeyboardEvent) => {
      const r = running;
      const code = bound(e);
      if (r) {
        if (e.key === 'Escape') return (taken(e), cancel());
        if (e.key === 'Enter') return (taken(e), end());
        if (e.code === r.code) {
          taken(e);
          // Tapped again: done. Held, its repeats do nothing.
          if (!e.repeat && !r.held) end();
          return;
        }
        if (['Shift', 'Control', 'Meta', 'Alt'].includes(e.key)) return;
        end();
        if (!code || e.repeat) return;
        taken(e);
        return start(code, e.timeStamp);
      }
      if (!code || !latest.current.enabled || e.repeat || isTyping(e.target)) return;
      taken(e);
      start(code, e.timeStamp);
    };
    const up = (e: KeyboardEvent) => {
      const r = running;
      if (!r || !r.held || e.code !== r.code) return;
      taken(e);
      if (r.changed || e.timeStamp - r.downAt >= HOLD_MS) return end();
      r.held = false;
      setState({ code: r.code, held: false });
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointerX = e.clientX;
      const r = running;
      if (!r || e.buttons) return;
      // Scrolled out of view meanwhile: it ends where it is.
      if (!latest.current.enabled) return end();
      const next = dragTo(
        r.anchor,
        e.clientX * r.unitsPerPixel,
        modifierFactor(e),
        r.value,
        r.range,
        r.extent,
        r.curve,
      );
      r.anchor = next.anchor;
      set(r, next.value);
    };
    const wheel = (e: WheelEvent) => {
      const r = running;
      if (!r) return;
      if (!latest.current.enabled) return end();
      // The page doesn't scroll meanwhile.
      taken(e);
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 800 : 1;
      // Shift turns a mouse's wheel sideways (macOS).
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      r.wheel -= delta * unit;
      const steps = Math.trunc(r.wheel / WHEEL_STEP_PX);
      if (!steps) return;
      r.wheel -= steps * WHEEL_STEP_PX;
      set(r, nudge(r.value, steps, modifierFactor(e), r.range, r.extent));
      // The next move starts from here.
      r.anchor = null;
    };
    // A click ends a tapped gesture.
    const press = () => running && end();
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('wheel', wheel, true);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('blur', end);
    };
  }, []);

  // Out of view (or no longer allowed): the gesture ends at its next event, as it is.
  return enabled ? state : null;
}
