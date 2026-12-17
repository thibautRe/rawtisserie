import { Box, HStack, Input, Kbd, Slider, Text } from '@chakra-ui/react';
import { InfoTip } from '../components/InfoTip.tsx';
import { memo, useEffect, useRef, useState } from 'react';
import type { SpeedTargetId } from './speedEdit.ts';
import { useSpeedKey } from './speedKeys.ts';
import {
  type DragAnchor,
  type Extent,
  LINEAR,
  type SliderCurve,
  type SliderRange,
  dragTo,
  fmt,
  fineStep,
  growExtent,
  modifierFactor,
  nudge,
  parseTyped,
  snapTo,
  typedText,
} from './slider.ts';

interface Props {
  label: string;
  value: number;
  /** The useful range, which drags and arrow keys stay in. */
  min: number;
  max: number;
  /** What the module accepts, which typing can reach. Defaults to the useful range. */
  hardMin?: number;
  hardMax?: number;
  step: number;
  defaultValue: number;
  format?: (v: number) => string;
  /** Typed values are in display units: `value × scale`, when `format` shows that. */
  scale?: number;
  /** A CSS gradient for the track, instead of a filled range. */
  track?: string;
  /**
   * Where the filled range starts. Defaults to the middle for symmetric ranges and to the
   * start otherwise; set it for a neutral point elsewhere (0 in -50 … +200). A tick
   * marks it when it's inside the range (0 for symmetric ones; none otherwise).
   */
  origin?: number;
  /**
   * A non-linear track (see `sinhCurve`). Must be a constant: it's compared by identity,
   * and a `track` gradient must use the same one.
   */
  curve?: SliderCurve;
  /** Steps through an enumeration: shows a tick per value, with no typing or modifiers. */
  detents?: boolean;
  disabled?: boolean;
  /** What the slider does, in a small "i" beside its label. */
  info?: string;
  /**
   * What speed edit calls it (roadmap 2.6): the key that drives it on this instance, if
   * any, shows by its label (`speedKeys.ts`).
   */
  speedTarget?: SpeedTargetId;
  /** Its label and value larger (speed edit's bar, where it's the whole point). */
  prominent?: boolean;
  onChange: (v: number) => void;
  onCommit: (v: number) => void;
}

export { fmt };

/** How far (px) a press may move and still count as a click (a double click resets). */
const DRAG_SLOP = 3;
/**
 * A finger's move before it's a drag (CSS px): sideways past this (more than it went up or
 * down), it moves the slider; up or down first, it's the panel's scroll.
 */
const TOUCH_SLOP = 8;
/** A tap sets the value where it lands, as a click does: a short one (ms) that didn't move. */
const TAP_MS = 500;
/**
 * How far above or below the track's row (CSS px) a tap still lands on it. Little: the label
 * is right above it, and a tap there does nothing (as a click).
 */
const TAP_REACH = 4;

const KEY_STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageUp: 10,
  PageDown: -10,
};

/** The filled range, as `Slider.Range` draws it (orange.solid/70). */
const FILL = 'color-mix(in srgb, var(--chakra-colors-orange-solid) 70%, transparent)';

/** The part of the track outside the useful range. */
const PAST_RANGE = 'var(--chakra-colors-yellow-solid)';

/**
 * A compact labelled slider; double-click resets it to its default (not when the second
 * press drags: that's a drag). Click (or right-click)
 * the number to type a value. Shift ×10 and Ctrl ×0.1 apply to drags and arrow keys.
 *
 * Drags and arrows stay on the track. Typing and values set from elsewhere (auto-tune) can
 * go past the useful range, up to the hard range: the track then grows to contain the
 * value, showing that part in another colour, and stays that way until it unmounts.
 *
 * Plain drags use the slider's own pointer handling. It ignores presses on the track with
 * Ctrl held and only reports positions on the track, so modifier drags measure the pointer
 * themselves, which lets them start anywhere on the track without a jump.
 *
 * Fingers never reach the slider's own handling (roadmap 10.2): the panel scrolls under
 * them (`touch-action: pan-y`), a tap does nothing, and only a drag that starts sideways
 * moves the value, by as much as the finger moves (relative, as modifier drags).
 *
 * Memoised on its value and range, ignoring `format`, `onChange` and `onCommit`: callers
 * write those inline, so they must not depend on render state (read the latest recipe at
 * call time), and a slider that gets rebound to something else needs a new `key`.
 */
export const ParamSlider = memo(
  function ParamSlider({
    label,
    value,
    min,
    max,
    hardMin = min,
    hardMax = max,
    step,
    defaultValue,
    format = fmt.signed2,
    scale = 1,
    track,
    origin,
    curve = LINEAR,
    detents,
    disabled,
    info,
    speedTarget,
    prominent,
    onChange,
    onCommit,
  }: Props) {
    const key = useSpeedKey(speedTarget);
    const textStyle = prominent ? 'sm' : 'xs';
    const range: SliderRange = { min, max, step, fine: step };
    const [typing, setTyping] = useState(false);
    const [extent, setExtent] = useState<Extent>(() => growExtent([min, max], value, range));
    const grown = growExtent(extent, value, range);
    if (grown !== extent) setExtent(grown);
    const [lo, hi] = grown;
    const drag = useRef<{ anchor: DragAnchor; value: number } | null>(null);
    const stopTracking = useRef<(() => void) | null>(null);
    // The last press moved the pointer: a double click ending it was a drag, not a reset.
    const pressMoved = useRef(false);
    useEffect(() => () => stopTracking.current?.(), []);

    const fine = (): SliderRange => ({ ...range, fine: fineStep(step, format, scale) });

    const step_ = (steps: number, factor: number) => {
      const next = nudge(value, steps, detents ? 1 : factor, fine(), grown);
      if (next !== value) onCommit(next);
    };

    const onPointerDownCapture = (e: React.PointerEvent) => {
      // A finger anywhere on it, its label too: a track is a small target for one (and a
      // label next to it is where the browser's touch adjustment sends one). Not typing.
      if (e.pointerType === 'touch') {
        const track = e.currentTarget.querySelector('[data-part="control"]');
        if (disabled || !track || typing) return;
        // Not to the slider, which would set the value where the finger landed.
        e.stopPropagation();
        return followTouch(e, track);
      }
      const control = e.target instanceof Element ? e.target.closest('[data-part="control"]') : null;
      if (disabled || !control || e.button !== 0) return;
      drag.current = { anchor: null, value };
      pressMoved.current = false;
      const [x0, y0] = [e.clientX, e.clientY];
      const unitsPerPixel = (curve.toPosition(hi) - curve.toPosition(lo)) / control.getBoundingClientRect().width;
      const follow = (ev: PointerEvent) => {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > DRAG_SLOP) pressMoved.current = true;
        const current = drag.current;
        const factor = modifierFactor(ev);
        if (detents || !current || (!current.anchor && factor === 1)) return;
        const next = dragTo(current.anchor, ev.clientX * unitsPerPixel, factor, current.value, fine(), grown, curve);
        drag.current = next;
        if (next.value !== current.value) onChange(next.value);
      };
      const stop = () => {
        window.removeEventListener('pointermove', follow, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        stopTracking.current = null;
      };
      // Not the slider's end event: it ignores presses on the track with Ctrl held.
      const finish = () => {
        stop();
        if (drag.current) onCommit(drag.current.value);
        drag.current = null;
      };
      stopTracking.current?.();
      // Capturing runs this before the slider's handling of the same event.
      window.addEventListener('pointermove', follow, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      stopTracking.current = stop;
      follow(e.nativeEvent);
    };

    /**
     * A finger on the slider: a scroll, or once it goes sideways, a relative drag along
     * `control`, which then keeps the finger to its end, however it moves; or a tap on the
     * track, which sets the value there as a click does.
     */
    const followTouch = (e: React.PointerEvent, control: Element) => {
      drag.current = null;
      pressMoved.current = false;
      const { pointerId } = e;
      const [x0, y0] = [e.clientX, e.clientY];
      const t0 = e.timeStamp;
      const unitsPerPixel = (curve.toPosition(hi) - curve.toPosition(lo)) / control.getBoundingClientRect().width;
      /** Up or down first: the scroll's, whatever the finger does next. */
      let scrolling = false;
      /** The finger at `x`, `y`: still deciding, or dragging. */
      const moveTo = (x: number, y: number) => {
        const [dx, dy] = [x - x0, y - y0];
        if (Math.hypot(dx, dy) > DRAG_SLOP) pressMoved.current = true;
        let current = drag.current;
        if (!current) {
          if (Math.hypot(dx, dy) < TOUCH_SLOP) return;
          if (Math.abs(dx) <= Math.abs(dy)) {
            scrolling = true;
            return;
          }
          // From where the finger is now: the slop doesn't move the value.
          current = drag.current = dragTo(null, x * unitsPerPixel, 1, value, range, grown, curve);
        }
        const next = dragTo(current.anchor, x * unitsPerPixel, 1, current.value, range, grown, curve);
        drag.current = next;
        if (next.value !== current.value) onChange(next.value);
      };
      const follow = (ev: PointerEvent) => {
        if (ev.pointerId === pointerId && !scrolling) moveTo(ev.clientX, ev.clientY);
      };
      // Once dragging, the drag is the finger's until it lifts, however it moves (drifting up
      // or down, slowing, going back). The browser may still cancel the pointer (iOS when the
      // finger slows, for its long press): the touch's own events go on, and lead from then.
      // And it mustn't start scrolling.
      let cancelled = false;
      const touchMove = (ev: TouchEvent) => {
        if (!drag.current) return;
        if (ev.cancelable) ev.preventDefault();
        const t = ev.touches[0];
        if (cancelled && t) moveTo(t.clientX, t.clientY);
      };
      const touchEnd = (ev: TouchEvent) => {
        if (drag.current && cancelled && ev.touches.length === 0) end();
      };
      const stop = () => {
        window.removeEventListener('pointermove', follow, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        window.removeEventListener('touchmove', touchMove, true);
        window.removeEventListener('touchend', touchEnd, true);
        window.removeEventListener('touchcancel', touchEnd, true);
        stopTracking.current = null;
      };
      const end = () => {
        stop();
        if (drag.current) onCommit(drag.current.value);
        drag.current = null;
      };
      // A scroll the browser took over ends with pointercancel, and no drag: nothing to commit.
      const finish = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (ev.type === 'pointercancel' && drag.current) {
          cancelled = true;
          return;
        }
        const tapped = !drag.current && ev.type === 'pointerup' && !scrolling && !pressMoved.current;
        end();
        if (tapped && ev.timeStamp - t0 < TAP_MS) tap(ev);
      };
      /** Where a click there would put it, if the tap is on the track (not its label). */
      const tap = (ev: PointerEvent) => {
        const r = control.getBoundingClientRect();
        if (ev.clientX < r.left || ev.clientX > r.right) return;
        if (ev.clientY < r.top - TAP_REACH || ev.clientY > r.bottom + TAP_REACH) return;
        const p = pos(lo) + ((ev.clientX - r.left) / r.width) * (pos(hi) - pos(lo));
        const next = snapTo(p, grown, range, curve);
        if (next !== value) onCommit(next);
      };
      stopTracking.current?.();
      window.addEventListener('pointermove', follow, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      window.addEventListener('touchmove', touchMove, { capture: true, passive: false });
      window.addEventListener('touchend', touchEnd, true);
      window.addEventListener('touchcancel', touchEnd, true);
      stopTracking.current = stop;
    };

    const onKeyDownCapture = (e: React.KeyboardEvent) => {
      if (disabled || typing) return;
      const steps = KEY_STEPS[e.key];
      if (steps) step_(steps, modifierFactor(e));
      else if (e.key === 'Home' && value !== lo) onCommit(lo);
      else if (e.key === 'End' && value !== hi) onCommit(hi);
      else if (e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      e.stopPropagation();
    };

    const finishTyping = (text: string | null) => {
      setTyping(false);
      const v = text === null ? null : parseTyped(text, scale, hardMin, hardMax);
      if (v !== null && v !== value) onCommit(v);
    };
    const startTyping = (e: React.SyntheticEvent) => {
      e.preventDefault();
      setTyping(true);
    };

    const pos = (v: number) => curve.toPosition(v);
    const percent = (v: number) => `${((pos(v) - pos(lo)) / (pos(hi) - pos(lo))) * 100}%`;
    const segment: React.CSSProperties = { position: 'absolute', top: 0, bottom: 0 };
    // The neutral point, which a tick marks (detents have a dot per value instead).
    const neutral = origin ?? (min === -max ? 0 : undefined);
    const tick = !detents && neutral !== undefined && neutral > min && neutral < max ? neutral : null;

    return (
      <Slider.Root
        size="sm"
        // In track positions: the same as values, unless there's a curve.
        min={pos(lo)}
        max={pos(hi)}
        // Ten times finer than the values: `snapTo` does that.
        step={detents ? step : step / 10}
        value={[pos(value)]}
        disabled={disabled}
        colorPalette="orange"
        // Symmetric bipolar parameters fill from their neutral (middle) point.
        origin={min === -max ? 'center' : 'start'}
        getAriaValueText={() => format(value)}
        onPointerDownCapture={onPointerDownCapture}
        onValueChange={(e) => {
          // Only a plain drag: `onPointerDownCapture` handles the rest.
          const current = drag.current;
          if (!current || current.anchor) return;
          const next = snapTo(e.value[0]!, grown, range, curve);
          drag.current = { anchor: null, value: next };
          if (next !== current.value) onChange(next);
        }}
        onKeyDownCapture={onKeyDownCapture}
        onDoubleClick={() => typing || pressMoved.current || onCommit(defaultValue)}
        title="Double-click to reset"
        gap="0"
        // Fingers scroll the panel (`followTouch`): not Chakra's `none`.
        touchAction="pan-y"
        // Nor a long press's selection or callout (iOS), which would cancel a slow drag.
        userSelect="none"
        css={{ WebkitTouchCallout: 'none' }}
      >
        <HStack justify="space-between" lineHeight="1.2">
          <HStack gap="1" minW="0">
            <Slider.Label
              textStyle={textStyle}
              color={prominent ? 'fg' : 'fg.muted'}
              fontWeight={prominent ? 'medium' : 'normal'}
              truncate
            >
              {label}
            </Slider.Label>
            {info && (
              // Its clicks are the tip's: no reset on a double click, no drag.
              <Box
                display="contents"
                onDoubleClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip>
              </Box>
            )}
            {/* By the label, where it stays put (the value's width changes). */}
            {key && (
              <Kbd
                size="sm"
                variant="outline"
                color="fg.subtle"
                flexShrink={0}
                title={`Speed edit: hold ${key} and move the mouse`}
                data-speed-key
              >
                {key}
              </Kbd>
            )}
          </HStack>
          <HStack gap="1.5" flexShrink={0}>
            {typing ? (
              <Input
                size="2xs"
                h="3.5"
                minH="0"
                w="16"
                px="1"
                textStyle="xs"
                fontFamily="numeric"
                textAlign="right"
                aria-label={label}
                autoFocus
                defaultValue={typedText(value, scale)}
                onFocus={(e) => e.target.select()}
                onBlur={(e) => finishTyping(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') finishTyping(e.currentTarget.value);
                  else if (e.key === 'Escape') {
                    // Tells the developer's shortcuts this press is taken.
                    e.preventDefault();
                    finishTyping(null);
                  }
                }}
              />
            ) : detents ? (
              <Text textStyle={textStyle} fontFamily="numeric" color={value === defaultValue ? 'fg.subtle' : 'fg'}>
                {format(value)}
              </Text>
            ) : (
              <Text
                as="button"
                textStyle={textStyle}
                fontFamily="numeric"
                fontVariantNumeric="tabular-nums"
                color={value === defaultValue ? 'fg.subtle' : 'fg'}
                cursor={disabled ? undefined : 'text'}
                title="Click to type a value"
                aria-label={`${label}: ${format(value)}, type a value`}
                {...{ type: 'button', disabled }}
                onClick={startTyping}
                onContextMenu={startTyping}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {format(value)}
              </Text>
            )}
          </HStack>
        </HStack>
        {/* The slider's own `touch-action: none` is inline. */}
        <Slider.Control minH="3.5" style={{ touchAction: 'pan-y' }}>
          <Slider.Track h="1px" bg="bg.emphasized" overflow="visible">
            {track ? (
              <div
                style={{ ...segment, left: percent(min), right: `calc(100% - ${percent(max)})`, background: track }}
              />
            ) : detents ? (
              // From the first dot, which is inset like the thumb (the slider's range starts at the track's edge).
              <div
                style={{
                  ...segment,
                  left: 'calc(var(--slider-thumb-width) / 2)',
                  width: 'calc(var(--slider-thumb-offset-0) - var(--slider-thumb-width) / 2)',
                  background: FILL,
                }}
              />
            ) : origin !== undefined ? (
              <div
                style={{
                  ...segment,
                  left: percent(Math.min(origin, value)),
                  right: `calc(100% - ${percent(Math.max(origin, value))})`,
                  background: FILL,
                }}
              />
            ) : (
              <Slider.Range bg="orange.solid/70" />
            )}
            {lo < min && <div style={{ ...segment, left: 0, width: percent(min), background: PAST_RANGE }} />}
            {hi > max && <div style={{ ...segment, left: percent(max), right: 0, background: PAST_RANGE }} />}
            {tick !== null && (
              <div
                aria-hidden
                style={{
                  ...segment,
                  top: -3,
                  bottom: -3,
                  left: `calc(${percent(tick)} - 0.5px)`,
                  width: 1,
                  background: 'var(--chakra-colors-fg-muted)',
                }}
              />
            )}
          </Slider.Track>
          <Slider.Thumb
            index={0}
            boxSize="2.5"
            bg="fg.muted"
            borderWidth="0"
            boxShadow="xs"
            _hover={{ bg: 'fg' }}
            _focusVisible={{ bg: 'fg', outline: '2px solid', outlineColor: 'orange.solid' }}
          >
            <Slider.HiddenInput />
          </Slider.Thumb>
          {/*
          Chakra places the dots for its own thumb size: centre them on the track, spanning it
          like the thumb. In the thumb's colour, also on the filled range (Chakra's turn into holes there), and
          under the thumb (whose z-index drops to the dots' while it has focus).
        */}
          {detents && (
            <Slider.MarkerGroup top="calc(50% - var(--slider-marker-size) / 2)" insetInline="0" zIndex="0">
              {Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step).map((v) => (
                <Slider.Marker key={v} value={v}>
                  <Slider.MarkerIndicator bg="fg.muted" />
                </Slider.Marker>
              ))}
            </Slider.MarkerGroup>
          )}
        </Slider.Control>
      </Slider.Root>
    );
  },
  (a, b) =>
    a.value === b.value &&
    a.label === b.label &&
    a.min === b.min &&
    a.max === b.max &&
    a.hardMin === b.hardMin &&
    a.hardMax === b.hardMax &&
    a.step === b.step &&
    a.defaultValue === b.defaultValue &&
    a.scale === b.scale &&
    a.track === b.track &&
    a.origin === b.origin &&
    a.curve === b.curve &&
    a.detents === b.detents &&
    a.disabled === b.disabled &&
    a.speedTarget === b.speedTarget &&
    a.prominent === b.prominent,
);
