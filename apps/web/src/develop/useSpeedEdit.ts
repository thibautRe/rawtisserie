/**
 * Speed edit's gesture (roadmap 2.6, the model in `speedEdit.ts`): a bound key takes its
 * slider, and the mouse drives it, moving (as a drag would, without the button: the
 * pointer isn't captured, only its moves are read) or scrolling (a step a notch). Shift
 * and Ctrl/⌘ make it ×10 and ×0.1 as on a slider; arrows step it too.
 *
 * Held (`HOLD_MS`, or moved meanwhile), the key's release commits it, one history entry.
 * Tapped, the gesture stays until Enter, a click, the same key again or another bound key
 * (which goes on with its own) commits it. Esc puts back the recipe it started from.
 * Any other key commits it and does what it does.
 *
 * Listens first (window, capture), so the developer's own shortcuts and a focused
 * slider never see the keys it takes.
 */
import type { EditParams } from '@rawtisserie/pipeline';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isTyping } from '../lib/keys.ts';
import {
  type SliderRange,
  LINEAR,
  type DragAnchor,
  dragTo,
  fineStep,
  fmt,
  growExtent,
  modifierFactor,
  nudge,
} from './slider.ts';
import {
  SPEED_TARGETS,
  type SpeedBinding,
  type SpeedContext,
  type SpeedGesture,
  activeBindings,
  resolveSpeedTarget,
  speedEditSettings,
  subscribeSpeedEdit,
  withSpeedValue,
} from './speedEdit.ts';

/** A press this long (ms) is a hold: its release commits. Shorter, and nothing moved: a tap. */
export const HOLD_MS = 300;
/** How far (CSS px) the mouse goes across a slider's useful range, as a slider about this wide. */
export const SPEED_TRACK_PX = 400;
/** Wheel distance (px, as browsers report a notch at about 100) per step. */
const WHEEL_STEP_PX = 50;

const ARROWS: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
const MODIFIERS = new Set(['Shift', 'Control', 'Meta', 'Alt', 'AltGraph', 'CapsLock']);

export interface SpeedEditOptions {
  /** Keys are taken (the photo is in, nothing modal is open). */
  enabled: boolean;
  /** The live recipe now. */
  live: () => EditParams;
  context: () => SpeedContext;
  /** Show a recipe (not committed). */
  onChange: (p: EditParams) => void;
  /** Commit a recipe: one history entry. */
  onCommit: (p: EditParams) => void;
  /** The auto-tune key. */
  onAutoTune: () => void;
  /** A gesture started: show its control. */
  onStart: (g: SpeedGesture) => void;
  /** A key whose slider this recipe can't take (no unmasked instance, no temperature…). */
  onRefused: (name: string, why: string) => void;
}

/** A gesture going on, as the bar shows it. */
export interface SpeedState {
  binding: SpeedBinding;
  gesture: SpeedGesture;
  /** Its key is held and its release will commit it; false once it's a tap's gesture. */
  held: boolean;
}

interface Running extends SpeedState {
  /** The recipe it started from (Esc). */
  base: EditParams;
  value: number;
  changed: boolean;
  downAt: number;
  anchor: DragAnchor;
  wheel: number;
  range: SliderRange;
  extent: readonly [number, number];
  unitsPerPixel: number;
}

const inDialog = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('[role="dialog"], [role="alertdialog"]');

export function useSpeedEdit(options: SpeedEditOptions) {
  const settings = useSyncExternalStore(subscribeSpeedEdit, speedEditSettings);
  const [state, setState] = useState<SpeedState | null>(null);
  const running = useRef<Running | null>(null);
  /** Where the pointer was last seen (CSS px): a gesture follows it from there, so its first move counts. */
  const pointerX = useRef<number | null>(null);
  const latest = useRef({ options, settings });
  useLayoutEffect(() => {
    latest.current = { options, settings };
  });

  const api = useRef({
    /** The slider at `v` (the bar's slider dragged, an arrow). */
    set: (v: number) => {
      const r = running.current;
      if (!r || v === r.value) return;
      const { options: o } = latest.current;
      r.value = v;
      r.changed = true;
      o.onChange(withSpeedValue(o.live(), r.gesture, v, o.context()));
    },
    /** End it, keeping what it did as one history entry. */
    commit: () => {
      const r = running.current;
      if (!r) return;
      running.current = null;
      setState(null);
      if (r.changed) latest.current.options.onCommit(latest.current.options.live());
    },
    /** End it, back to the recipe it started from. */
    cancel: () => {
      const r = running.current;
      if (!r) return;
      running.current = null;
      setState(null);
      if (r.changed) latest.current.options.onChange(r.base);
    },
    start: (binding: SpeedBinding, at: number) => {
      const { options: o } = latest.current;
      const target = SPEED_TARGETS[binding.target];
      if (target.type === 'action') return o.onAutoTune();
      const ctx = o.context();
      const base = o.live();
      const resolved = resolveSpeedTarget(base, target, ctx);
      if ('error' in resolved) return o.onRefused(target.name, resolved.error);
      const { gesture } = resolved;
      const spec = target.slider;
      const range: SliderRange = {
        min: spec.min,
        max: spec.max,
        step: spec.step,
        fine: fineStep(spec.step, spec.format ?? fmt.signed2, spec.scale ?? 1),
      };
      const extent = growExtent([spec.min, spec.max], gesture.value, range);
      const curve = spec.curve ?? LINEAR;
      const r: Running = {
        binding,
        gesture,
        held: true,
        base,
        value: gesture.value,
        changed: false,
        downAt: at,
        anchor: null,
        wheel: 0,
        range,
        extent,
        unitsPerPixel: (curve.toPosition(extent[1]) - curve.toPosition(extent[0])) / SPEED_TRACK_PX,
      };
      const x = pointerX.current;
      if (x !== null) r.anchor = { position: x * r.unitsPerPixel, value: r.value, factor: 1 };
      running.current = r;
      setState({ binding, gesture, held: true });
      o.onStart(gesture);
    },
  }).current;

  useEffect(() => {
    const step = (r: Running, steps: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
      api.set(nudge(r.value, steps, modifierFactor(e), r.range, r.extent));
      // The next move starts from here.
      r.anchor = null;
    };
    const taken = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const down = (e: KeyboardEvent) => {
      const { options: o, settings: s } = latest.current;
      const r = running.current;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      const bound = plain ? activeBindings(s).find((b) => b.code === e.code) : undefined;
      if (r) {
        if (MODIFIERS.has(e.key)) return;
        if (e.key === 'Escape') return (taken(e), api.cancel());
        if (e.key === 'Enter') return (taken(e), api.commit());
        if (e.code === r.binding.code) {
          taken(e);
          // Tapped again: done. Held, its repeats do nothing.
          if (!e.repeat && !r.held) api.commit();
          return;
        }
        const arrow = ARROWS[e.key];
        if (arrow) return (taken(e), step(r, arrow, e));
        api.commit();
        if (!bound || e.repeat) return;
        taken(e);
        return api.start(bound, e.timeStamp);
      }
      if (!bound || !o.enabled || e.repeat || isTyping(e.target) || inDialog(e.target)) return;
      taken(e);
      api.start(bound, e.timeStamp);
    };
    const up = (e: KeyboardEvent) => {
      const r = running.current;
      if (!r || !r.held || e.code !== r.binding.code) return;
      taken(e);
      if (r.changed || e.timeStamp - r.downAt >= HOLD_MS) return api.commit();
      r.held = false;
      setState({ binding: r.binding, gesture: r.gesture, held: false });
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') pointerX.current = e.clientX;
      const r = running.current;
      // A button held is a drag of something else (the bar's own slider).
      if (!r || e.pointerType === 'touch' || e.buttons) return;
      // Going to the bar's buttons moves nothing: from there, it follows from where it's left.
      if (e.target instanceof Element && e.target.closest('[data-mode-bar="speed"]')) {
        r.anchor = null;
        return;
      }
      const curve = r.gesture.target.slider.curve ?? LINEAR;
      const next = dragTo(r.anchor, e.clientX * r.unitsPerPixel, modifierFactor(e), r.value, r.range, r.extent, curve);
      r.anchor = next.anchor;
      api.set(next.value);
    };
    const wheel = (e: WheelEvent) => {
      const r = running.current;
      if (!r) return;
      // Neither the zoom nor a panel scrolls meanwhile; nor the browser's zoom (Ctrl).
      taken(e);
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 800 : 1;
      // Shift turns a mouse's wheel sideways (macOS).
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      r.wheel -= delta * unit;
      const steps = Math.trunc(r.wheel / WHEEL_STEP_PX);
      if (!steps) return;
      r.wheel -= steps * WHEEL_STEP_PX;
      step(r, steps, e);
    };
    // A click anywhere but the bar (whose slider and buttons are the gesture's) commits it.
    const press = (e: PointerEvent) => {
      if (!running.current) return;
      if (e.target instanceof Element && e.target.closest('[data-mode-bar="speed"]')) return;
      api.commit();
    };
    const blur = () => api.commit();
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('wheel', wheel, true);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('blur', blur);
    };
  }, [api]);

  // Nothing modal over a gesture: what opens one ends it.
  useEffect(() => {
    if (!options.enabled) api.commit();
  }, [options.enabled, api]);

  return { state, settings, set: api.set, commit: api.commit, cancel: api.cancel };
}
