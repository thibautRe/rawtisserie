import {
  Badge,
  Box,
  Button,
  HStack,
  IconButton,
  Menu,
  NativeSelect,
  Popover,
  Portal,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import {
  type BlendMode,
  type EditParams,
  FULCRUM_BLEND_MODES,
  type Mask,
  type MaskRange,
  MASK_OPS,
  type MaskOp,
  type MaskPart,
  type ModuleKind,
  SOURCE_MASK_KINDS,
  addMaskPart,
  defaultMask,
  isDisplayReferred,
  isRangeKind,
  maskPart,
  moveMaskPart,
  removeMaskPart,
  updateMask,
  updateMaskPart,
  updateShape,
  MAP_KINDS,
  type MapKind,
} from '@rawtisserie/pipeline';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Contrast,
  Droplet,
  Eye,
  Mountain,
  Cloud,
  Palette,
  Pipette,
  Plus,
  ScanEye,
  SlidersHorizontal,
  SquaresExclude,
  SquaresIntersect,
  SquaresSubtract,
  SquaresUnite,
  Sun,
  Trash2,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { MapState, MapStates } from '../api/maps.ts';
import {
  MAP_RANGES,
  type Handle,
  RANGES,
  RANGE_KEYS,
  type RangeConfig,
  moveHandle,
  rangeConfig,
  rangePolygons,
  growSpan,
  shiftRange,
  trackSpan,
} from './masks.ts';
import { ParamSlider } from './ParamSlider.tsx';
import type { MaskView } from './protocol.ts';
import { type ShapeUi, isEditing } from './retouch.ts';
import { BrushSettings, ShapeSettingsSliders, ShapeToolBar } from './ShapeTools.tsx';
import { type ShapeSettings, withShapeSettings } from './shapeSettings.ts';

const OP_LABELS: Record<MaskOp, string> = {
  union: 'Add',
  intersection: 'Intersect',
  difference: 'Subtract',
  exclusion: 'Exclude',
};
const OP_TITLES: Record<MaskOp, string> = {
  union: 'Add to the parts above: where either selects',
  intersection: 'Keep only where the parts above select too',
  difference: 'Take away from the parts above',
  exclusion: 'Where it or the parts above select, not both',
};
const OP_ICONS: Record<MaskOp, typeof Sun> = {
  union: SquaresUnite,
  intersection: SquaresIntersect,
  difference: SquaresSubtract,
  exclusion: SquaresExclude,
};

/**
 * How a part combines with the parts above it: a menu of the ops with their icons, the
 * trigger showing the icon.
 */
function OpMenu({
  value,
  label,
  onChange,
}: {
  value: MaskOp;
  /** What it sets, for assistive technologies ("How part 2 combines"). */
  label: string;
  onChange: (op: MaskOp) => void;
}) {
  const Icon = OP_ICONS[value];
  return (
    <Menu.Root positioning={{ placement: 'bottom-end' }}>
      <Menu.Trigger asChild>
        <Button
          size="2xs"
          variant="ghost"
          px="1"
          gap="0.5"
          flexShrink={0}
          aria-label={`${label}: ${OP_LABELS[value]}`}
          title={`${OP_LABELS[value]}: ${OP_TITLES[value].toLowerCase()}`}
        >
          <Icon />
          <ChevronDown />
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="44">
            <Menu.RadioItemGroup value={value} onValueChange={(d) => onChange(d.value as MaskOp)}>
              {MASK_OPS.map((op) => {
                const OpIcon = OP_ICONS[op];
                return (
                  <Menu.RadioItem key={op} value={op} title={OP_TITLES[op]}>
                    <OpIcon />
                    <Box flex="1">{OP_LABELS[op]}</Box>
                    <Menu.ItemIndicator />
                  </Menu.RadioItem>
                );
              })}
            </Menu.RadioItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/** A channel's swatch in the Add menu: a dot of its colour. */
const swatch = (color: string) =>
  function Swatch() {
    return <Box boxSize="3" borderRadius="full" bg={color} borderWidth="1px" borderColor="border" />;
  };

/** The Add menu's icon of each range. */
const RANGE_ICONS: Record<(typeof RANGE_KEYS)[number], React.ComponentType> = {
  luminance: Sun,
  saturation: Droplet,
  hue: Palette,
  red: swatch('#e5484d'),
  green: swatch('#30a46c'),
  blue: swatch('#3e63dd'),
};

/** Blend modes, grouped as the menu shows them. */
const BLEND_GROUPS: { label: string; modes: BlendMode[] }[] = [
  { label: 'Normal', modes: ['normal'] },
  { label: 'Lighten and darken', modes: ['lighten', 'darken', 'screen', 'multiply', 'divide'] },
  { label: 'Contrast', modes: ['overlay', 'softLight', 'hardLight'] },
  { label: 'Arithmetic', modes: ['addition', 'subtraction', 'difference'] },
  { label: 'Means', modes: ['average', 'geometricMean', 'harmonicMean'] },
  { label: 'Components', modes: ['chroma', 'luminance', 'red', 'green', 'blue'] },
];
const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  lighten: 'Lighten',
  darken: 'Darken',
  multiply: 'Multiply',
  divide: 'Divide',
  addition: 'Addition',
  subtraction: 'Subtraction',
  difference: 'Difference',
  average: 'Average',
  geometricMean: 'Geometric mean',
  harmonicMean: 'Harmonic mean',
  screen: 'Screen',
  overlay: 'Overlay',
  softLight: 'Soft light',
  hardLight: 'Hard light',
  chroma: 'Chroma',
  luminance: 'Luminance',
  red: 'Red',
  green: 'Green',
  blue: 'Blue',
};
/** What each mode gives, with `a` the module's input and `b` its output. */
const BLEND_TITLES: Record<BlendMode, string> = {
  normal: 'The module’s output',
  lighten: 'The brighter of input and output, per channel',
  darken: 'The darker of input and output, per channel',
  multiply: 'Input × output, divided by the fulcrum (white, after filmic): darkens where the output is below it',
  divide: 'Input ÷ output, times the fulcrum (white, after filmic)',
  addition: 'Input + output',
  subtraction: 'Input − output, down to black',
  difference: 'How far the output is from the input',
  average: 'Halfway between input and output',
  geometricMean: '√(input × output): halfway in exposure',
  harmonicMean: '2·input·output ÷ (input + output): leans to the darker',
  screen: 'Brightens by the output, never darkens',
  overlay: 'Contrast steered by the input: darker below the fulcrum, brighter above',
  softLight: 'Gentle contrast steered by the output: darker below the fulcrum, brighter above',
  hardLight: 'Strong contrast steered by the output: darker below the fulcrum, brighter above',
  chroma: 'The output’s colour at the input’s brightness',
  luminance: 'The output’s brightness with the input’s colour',
  red: 'Only the output’s red channel',
  green: 'Only the output’s green channel',
  blue: 'Only the output’s blue channel',
};
const signedEv = (v: number) =>
  `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)
    .toFixed(2)
    .replace(/\.?0+$/, '')} EV`;

/** An instance whose mask a raster part can read (`rasterSources`), with its title. */
export interface RasterSource {
  id: string;
  title: string;
}

const TRACK_H = 14;

/**
 * A feathered range `[a, b, c, d]` on a track: drag a handle (`a` and `d` at the
 * bottom, `b` and `c` at the top) or the shape between them to move it all. Held past
 * an end of the track (which works at the edge of the screen too: the track stops short
 * of it), the track widens under the pointer, up to the hard limits, so the handle keeps
 * going; on release the track fits the range again. Handles take arrow keys (Shift: ×10).
 */
function RangeSlider({
  config: c,
  value,
  view,
  onView,
  picking,
  onPicking,
  onChange,
  onCommit,
}: {
  config: RangeConfig;
  value: MaskRange;
  /** What the overlay shows of this range: where it applies, its values, or neither. */
  view: 'selection' | 'values' | null;
  onView: (view: 'selection' | 'values' | null) => void;
  /** Clicks on the image pick this range from it. */
  picking: boolean;
  /** Turn picking on or off; without it, the range isn't picked from the image. */
  onPicking: ((on: boolean) => void) | null;
  onChange: (r: MaskRange) => void;
  onCommit: (r: MaskRange) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const drag = useRef<{
    handle: Handle | 'all';
    from: MaskRange;
    start: number;
    last: MaskRange;
    span: [number, number];
    clientX: number;
    /** The animation frame widening the track, while the pointer is past one of its ends. */
    frame: number | null;
    time: number;
  } | null>(null);
  const range = value;
  const span = drag.current?.span ?? trackSpan(value, c);
  const at = (clientX: number, [lo, hi] = span) => {
    const r = track.current!.getBoundingClientRect();
    return lo + ((clientX - r.left) / r.width) * (hi - lo);
  };
  const x = (v: number) => `${((v - span[0]) / (span[1] - span[0])) * 100}%`;
  const onDown = (handle: Handle | 'all') => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = {
      handle,
      from: value,
      start: at(e.clientX),
      last: value,
      span,
      clientX: e.clientX,
      frame: null,
      time: 0,
    };
  };
  /** Where the pointer is past the track: -1 left of it, 1 right of it, 0 over it. */
  const past = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return clientX > r.right ? 1 : clientX < r.left ? -1 : 0;
  };
  const apply = (d: NonNullable<typeof drag.current>) => {
    const v = at(d.clientX, d.span);
    const next = d.handle === 'all' ? shiftRange(d.from, v - d.start, c) : moveHandle(d.from, d.handle, v, c);
    if (next.some((x, i) => x !== d.last[i])) {
      d.last = next;
      onChange(next);
    }
  };
  const grow = (time: number) => {
    const d = drag.current;
    if (!d) return;
    const side = past(d.clientX);
    if (!side) {
      d.frame = null;
      return;
    }
    const seconds = Math.min(0.1, (time - d.time) / 1000);
    d.time = time;
    d.span = growSpan(d.span, side, seconds, c);
    apply(d);
    d.frame = requestAnimationFrame(grow);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.clientX = e.clientX;
    apply(d);
    if (past(e.clientX) && !c.wrap && d.frame === null) {
      d.time = performance.now();
      d.frame = requestAnimationFrame(grow);
    }
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.frame != null) cancelAnimationFrame(d.frame);
    if (d) onCommit(d.last);
  };
  const onKey = (h: Handle) => (e: React.KeyboardEvent) => {
    const dir =
      e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    onCommit(moveHandle(value, h, value[h] + dir * c.step * (e.shiftKey ? 10 : 1), c));
  };
  const polygons = width ? rangePolygons(range, c, width, TRACK_H, span) : [];
  const names = ['start of the rise', 'start of the plateau', 'end of the plateau', 'end of the fall'];
  return (
    <Stack gap="1">
      <HStack justify="space-between" pl="2">
        <Text textStyle="2xs" color="fg.muted" fontFamily="numeric" fontVariantNumeric="tabular-nums" title={c.hint}>
          {`${c.format(value[1])} … ${c.format(value[2])}`}
        </Text>
        <HStack gap="0.5">
          {onPicking && (
            <IconButton
              size="2xs"
              variant={picking ? 'solid' : 'ghost'}
              colorPalette={picking ? 'orange' : 'gray'}
              aria-pressed={picking}
              aria-label={`Pick the ${c.label.toLowerCase()} from the image`}
              title={
                picking
                  ? 'Click or drag over the image to pick; Shift widens the range (Esc to stop)'
                  : `Pick the ${c.label.toLowerCase()} from the image: click or drag over it`
              }
              onClick={() => onPicking(!picking)}
            >
              <Pipette />
            </IconButton>
          )}
          <IconButton
            size="2xs"
            variant={view === 'selection' ? 'subtle' : 'ghost'}
            colorPalette={view === 'selection' ? 'yellow' : 'gray'}
            aria-pressed={view === 'selection'}
            aria-label={`Show where the ${c.label.toLowerCase()} range applies`}
            title={`Show where this ${c.label.toLowerCase()} range applies alone, in yellow`}
            onClick={() => onView(view === 'selection' ? null : 'selection')}
          >
            <ScanEye />
          </IconButton>
          <IconButton
            size="2xs"
            variant={view === 'values' ? 'subtle' : 'ghost'}
            colorPalette={view === 'values' ? 'orange' : 'gray'}
            aria-pressed={view === 'values'}
            aria-label={`Show the image’s ${c.label.toLowerCase()}`}
            title={
              c === MAP_RANGES.depth || c === MAP_RANGES.sky
                ? `Show the photo’s ${c.label.toLowerCase()}, in the colours of this track`
                : `Show the module’s input as ${c.label.toLowerCase()}, in the colours of this track`
            }
            onClick={() => onView(view === 'values' ? null : 'values')}
          >
            <Eye />
          </IconButton>
        </HStack>
      </HStack>
      <Box
        ref={(el: HTMLDivElement | null) => {
          track.current = el;
          if (el && el.clientWidth !== width) setWidth(el.clientWidth);
        }}
        position="relative"
        h={`${TRACK_H}px`}
        my="1"
        borderRadius="sm"
        style={{ background: c.track(span[0], span[1]), touchAction: 'none' }}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        {value && (
          <>
            <svg
              width="100%"
              height={TRACK_H}
              style={{ position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: 'inherit' }}
            >
              {polygons.map((points, i) => (
                <g key={i} style={{ cursor: 'grab' }} onPointerDown={onDown('all')}>
                  <polygon points={points} fill="rgba(255,255,255,.28)" />
                  {/* The rise, plateau and fall; not the bottom edge. */}
                  <polyline points={points} fill="none" stroke="white" strokeWidth={1.5} />
                </g>
              ))}
            </svg>
            {range.map((v, i) => (
              <Box
                key={i}
                role="slider"
                tabIndex={0}
                aria-label={`${c.label}: ${names[i]}`}
                aria-valuemin={c.hardMin}
                aria-valuemax={c.hardMax}
                aria-valuenow={v}
                aria-valuetext={c.format(v)}
                position="absolute"
                left={x(v)}
                top={i === 1 || i === 2 ? '-5px' : undefined}
                bottom={i === 0 || i === 3 ? '-5px' : undefined}
                transform="translateX(-50%)"
                w="2.5"
                h="2.5"
                borderRadius="full"
                bg="white"
                borderWidth="1.5px"
                borderColor="orange.solid"
                boxShadow="xs"
                cursor="ew-resize"
                _focusVisible={{ outline: '2px solid', outlineColor: 'orange.focusRing' }}
                onPointerDown={onDown(i as Handle)}
                onKeyDown={onKey(i as Handle)}
              />
            ))}
          </>
        )}
      </Box>
    </Stack>
  );
}

interface Props {
  kind: ModuleKind;
  id: string;
  mask: Mask;
  /** Each part's name in the list (`partName`). */
  names: string[];
  /** Each shape part's shape's settings (opacity, feather, a stroke's size…); null for other parts. */
  settings: (ShapeSettings | null)[];
  /** The instances whose masks it can use (before it in the pipeline). */
  sources: RasterSource[];
  ui: ShapeUi;
  /** The recipe now, for handlers (the editor is memoised with its section). */
  params: () => EditParams;
  /** The instance's name, for history labels. */
  title: () => string;
  onChange: (p: EditParams) => void;
  onCommit: (p: EditParams, label?: string) => void;
  onUi: (patch: Partial<ShapeUi>) => void;
  /**
   * Where the photo's maps stand (`idle`: not asked for yet), when it can have them:
   * depth and sky parts are offered then.
   */
  maps: MapStates | null;
  /** Ask for a map again, after it failed. */
  onRetryMap: (kind: MapKind) => void;
}

/** What a map part's map is doing, when it's not simply there. */
const MAP_NOTES: Record<MapKind, Partial<Record<MapState, string>>> = {
  depth: { loading: 'Estimating depth…', unavailable: 'Cannot estimate depth', failed: 'Cannot estimate depth' },
  sky: { loading: 'Finding the sky…', unavailable: 'Cannot find the sky', failed: 'Cannot find the sky' },
};

/** The Add menu's map parts: what each is, its icon. */
const MAP_ITEMS: Record<MapKind, typeof Mountain> = { depth: Mountain, sky: Cloud };

const isMapKind = (kind: MaskPart['kind']): kind is MapKind => kind === 'depth' || kind === 'sky';

/** A group's header, as colour balance's (Saturation, Brilliance). */
function GroupTitle({ children, hint, first }: { children: string; hint: string; first?: boolean }) {
  return (
    <Text
      textStyle="xs"
      fontFamily="label"
      fontWeight="medium"
      textTransform="uppercase"
      letterSpacing="wider"
      color="fg.subtle"
      pt={first ? '0' : '2'}
      title={hint}
    >
      {children}
    </Text>
  );
}

/**
 * An instance's mask (roadmap 4.5, 4.22): its parts (shapes edited on the image with the
 * shape tools, ranges of the module's input, the photo's depth and sky, other modules' masks),
 * each combined in order with the parts above it, and inverted or faded on its own; then
 * the whole mask's feather, invert and opacity, how the module's output blends with its
 * input (4.11), and the yellow overlay that shows where it applies.
 */
export function MaskEditor({
  kind,
  id,
  mask,
  names,
  settings,
  sources,
  ui,
  params,
  title,
  onChange,
  onCommit,
  onUi,
  maps,
  onRetryMap,
}: Props) {
  const editing = isEditing(ui, 'mask', id);
  const parts = mask.parts;
  const sel = editing && ui.selected !== null && ui.selected < parts.length ? ui.selected : null;
  const overlay = ui.maskOverlay?.id === id ? ui.maskOverlay : null;
  const picking = ui.pick?.kind === 'maskRange' && ui.pick.id === id ? ui.pick.index : null;
  const show = (view: MaskView | null) => onUi({ maskOverlay: view && { id, ...view } });
  const hasRanges = parts.some((p) => isRangeKind(p.kind));
  /** What the maps the mask reads (or the overlay shows) are doing, when not simply there. */
  const mapNotes = MAP_KINDS.flatMap((k) => {
    const state = maps?.[k];
    const note = state && state !== 'idle' ? MAP_NOTES[k][state] : undefined;
    return note && (parts.some((p) => p.kind === k) || overlay?.part === k) ? [{ kind: k, note, state }] : [];
  });
  /** What the overlay shows of part `i` (a range or depth) alone, if anything. */
  const viewOf = (part: MaskPart, i: number): 'selection' | 'values' | null => {
    if (!overlay || overlay.part !== part.kind) return null;
    const shown = overlay.index ?? parts.findIndex((p) => p.kind === part.kind);
    return shown === i ? (overlay.values ? 'values' : 'selection') : null;
  };
  const blendSelectId = useId();
  const sourceTitle = (source: string) => sources.find((s) => s.id === source)?.title;
  /** Part `i` now (handlers read the recipe, not the props). */
  const partNow = (i: number) => params().modules.find((m) => m.id === id)?.mask?.parts[i];
  /** Add a part from the Add menu: a range, the depth, or another instance's mask. */
  const addPart = (value: string) => {
    const [what, arg] = value.split(':', 2) as [string, string | undefined];
    const part =
      what === 'range' && arg && isRangeKind(arg as MaskPart['kind'])
        ? maskPart({
            kind: arg as (typeof RANGE_KEYS)[number],
            range: RANGES[arg as (typeof RANGE_KEYS)[number]].initial,
          })
        : what === 'depth' || what === 'sky'
          ? maskPart({ kind: what, range: MAP_RANGES[what].initial })
          : what === 'raster' && arg
            ? maskPart({ kind: 'raster', source: arg })
            : null;
    if (!part || part.kind === 'shape') return;
    const name =
      part.kind === 'raster'
        ? `mask of ${sourceTitle(part.source) ?? part.source}`
        : rangeConfig(part.kind).label.toLowerCase();
    onCommit(addMaskPart(params(), kind, id, part), `${title()}: mask ${name} added`);
  };
  /** Part `i`'s shape with `patch` applied, or the recipe as it is without one. */
  const withSettings = (i: number, patch: Partial<ShapeSettings>) => {
    const p = params();
    const part = partNow(i);
    const shape = part?.kind === 'shape' ? p.shapes?.[part.shape] : undefined;
    return part?.kind === 'shape' && shape ? updateShape(p, part.shape, withShapeSettings(shape, patch)) : p;
  };
  const editPart = (i: number, patch: Partial<MaskPart>) => updateMaskPart(params(), kind, id, i, patch);
  /** What shows one part alone, or picks for it, no longer matches once parts move: it stops. */
  const forgetPartViews = () => {
    if (overlay && overlay.part !== 'mask') show(null);
    if (picking !== null) onUi({ pick: null });
  };
  const removePart = (i: number) => {
    onCommit(removeMaskPart(params(), kind, id, i), `${title()}: mask ${names[i]?.toLowerCase() ?? 'part'} removed`);
    forgetPartViews();
    if (sel !== null && sel >= i) onUi({ selected: sel === i ? null : sel - 1 });
  };
  const movePart = (i: number, to: number) => {
    onCommit(moveMaskPart(params(), kind, id, i, to), `${title()}: mask part moved`);
    forgetPartViews();
    if (sel === i) onUi({ selected: to });
    else if (sel === to) onUi({ selected: i });
  };
  const display = isDisplayReferred(kind);
  const edit = (patch: Partial<Mask>) => updateMask(params(), kind, id, patch);
  /** Props for a slider bound to a numeric field of the mask. */
  const bind = (key: 'feather' | 'opacity' | 'blendFulcrum') => ({
    value: mask[key],
    defaultValue: defaultMask[key],
    onChange: (v: number) => onChange(edit({ [key]: v })),
    onCommit: (v: number) => onCommit(edit({ [key]: v })),
  });
  // Glow and diffuse may take what they spread from the mask, and spread it anywhere.
  const sourceable = SOURCE_MASK_KINDS.includes(kind);
  const source = sourceable && mask.source;
  return (
    <Stack gap="1.5">
      <Stack gap="1.5" opacity={mask.enabled ? 1 : 0.5}>
        <GroupTitle
          first
          hint={
            source
              ? 'The mask selects what the module spreads from; the result lands anywhere'
              : "How the module's output mixes with its input, inside the mask"
          }
        >
          Blending
        </GroupTitle>
        {sourceable && (
          <Switch.Root
            size="xs"
            colorPalette="orange"
            checked={mask.source}
            onCheckedChange={(d) =>
              onCommit(edit({ source: d.checked }), `${title()}: mask ${d.checked ? 'the source' : 'the result'}`)
            }
            title={
              kind === 'glow'
                ? 'The light comes from the masked part only, and glows past the mask’s edge (bloom and halos around a subject). Off, the mask limits where the glow lands.'
                : 'The masked part of the image is diffused and laid over the rest, so it spreads past the mask’s edge. Off, the mask limits where the module applies.'
            }
          >
            <Switch.HiddenInput />
            <Switch.Control />
            <Switch.Label textStyle="2xs" color="fg.muted">
              {kind === 'glow' ? 'Mask where the light comes from' : 'Mask what spreads'}
            </Switch.Label>
          </Switch.Root>
        )}
        <ParamSlider
          label="Opacity"
          min={0}
          max={1}
          step={0.01}
          scale={100}
          format={(v) => `${Math.round(v * 100)} %`}
          {...bind('opacity')}
        />
        {!source && (
          <HStack gap="2">
            <Text asChild textStyle="xs" color="fg.muted" w="16" flexShrink={0}>
              <label htmlFor={blendSelectId}>Blend</label>
            </Text>
            <NativeSelect.Root size="xs" flex="1">
              <NativeSelect.Field
                id={blendSelectId}
                value={mask.blend}
                title={`${BLEND_TITLES[mask.blend]}. ${
                  display
                    ? 'After filmic, it blends display-referred (encoded sRGB).'
                    : 'Before filmic, it blends scene-referred (linear).'
                }`}
                onChange={(ev) => {
                  const blend = ev.target.value as BlendMode;
                  onCommit(edit({ blend }), `${title()}: blend ${BLEND_LABELS[blend].toLowerCase()}`);
                }}
              >
                {BLEND_GROUPS.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.modes.map((mode) => (
                      <option key={mode} value={mode} title={BLEND_TITLES[mode]}>
                        {BLEND_LABELS[mode]}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </HStack>
        )}
        {!source && !display && FULCRUM_BLEND_MODES.includes(mask.blend) && (
          <ParamSlider
            label="Fulcrum"
            min={-3}
            max={3}
            hardMin={-10}
            hardMax={10}
            step={0.05}
            format={signedEv}
            {...bind('blendFulcrum')}
          />
        )}
        <GroupTitle hint="What the mask selects: shapes drawn on the image, ranges of the module's input, the photo's depth and other modules' masks, each combined in order with the parts above it">
          Parts
        </GroupTitle>
        <ShapeToolBar ui={ui} target="mask" id={id} kind={kind} noun="mask shapes" onUi={onUi}>
          <Menu.Root positioning={{ placement: 'bottom-start' }} onSelect={(d) => addPart(d.value)}>
            <Menu.Trigger asChild>
              <IconButton
                aria-label="Add a part"
                title="Add a part: a range of the module's input, the photo's depth, or another module's mask"
              >
                <Plus />
              </IconButton>
            </Menu.Trigger>
            <Portal>
              <Menu.Positioner>
                <Menu.Content minW="48" maxH="min(28rem, 70vh)" overflowY="auto">
                  {RANGE_KEYS.map((key) => {
                    const Icon = RANGE_ICONS[key];
                    return (
                      <Menu.Item key={key} value={`range:${key}`} title={RANGES[key].hint}>
                        <Icon />
                        {RANGES[key].label}
                      </Menu.Item>
                    );
                  })}
                  {maps && (
                    <>
                      <Menu.Separator />
                      {MAP_KINDS.map((k) => {
                        const Icon = MAP_ITEMS[k];
                        return (
                          <Menu.Item key={k} value={k} title={`${MAP_RANGES[k].hint} (estimated by a neural network)`}>
                            <Icon />
                            <Box flex="1">{MAP_RANGES[k].label}</Box>
                            <Badge
                              size="xs"
                              variant="outline"
                              colorPalette="gray"
                              color="fg.subtle"
                              fontFamily="label"
                              letterSpacing="wider"
                            >
                              AI
                            </Badge>
                          </Menu.Item>
                        );
                      })}
                    </>
                  )}
                  {/* Multiple exposure's mask is made on the sensor, before any other. */}
                  {kind !== 'multipleExposure' && <Menu.Separator />}
                  {kind !== 'multipleExposure' && (
                    <Menu.ItemGroup>
                      <Menu.ItemGroupLabel>Mask of another module</Menu.ItemGroupLabel>
                      {sources.length ? (
                        sources.map((s) => (
                          <Menu.Item key={s.id} value={`raster:${s.id}`}>
                            {s.title}
                          </Menu.Item>
                        ))
                      ) : (
                        <Menu.Item value="" disabled>
                          No module before this one
                        </Menu.Item>
                      )}
                    </Menu.ItemGroup>
                  )}
                </Menu.Content>
              </Menu.Positioner>
            </Portal>
          </Menu.Root>
        </ShapeToolBar>
        {editing && ui.tool === 'brush' && <BrushSettings ui={ui} onUi={onUi} />}
        {parts.length > 0 && (
          <Stack gap="1">
            {parts.map((part, i) => {
              const name = names[i] ?? '';
              const range = 'range' in part && (isMapKind(part.kind) || isRangeKind(part.kind)) ? part : null;
              return (
                <Stack key={i} gap="0.5" data-mask-part={part.kind}>
                  <HStack gap="1">
                    <Button
                      size="2xs"
                      flex="1"
                      minW="0"
                      justifyContent="flex-start"
                      variant={i === sel ? 'subtle' : 'ghost'}
                      colorPalette={i === sel ? 'orange' : 'gray'}
                      onClick={() => onUi({ editing: true, target: 'mask', instance: id, kind, selected: i })}
                      title={
                        part.kind === 'raster'
                          ? `Where ${sourceTitle(part.source) ?? 'a module no longer before this one'} applies`
                          : range
                            ? rangeConfig(range.kind).hint
                            : undefined
                      }
                    >
                      <Text as="span" truncate>
                        {i + 1}. {name}
                        {part.opacity < 1 ? ` · ${Math.round(part.opacity * 100)} %` : ''}
                      </Text>
                    </Button>
                    {i > 0 ? (
                      <OpMenu
                        value={part.op}
                        label={`How part ${i + 1} combines`}
                        onChange={(op) =>
                          onCommit(
                            editPart(i, { op }),
                            `${title()}: mask ${name.toLowerCase()} ${OP_LABELS[op].toLowerCase()}`,
                          )
                        }
                      />
                    ) : (
                      // The first part is taken as it is: the space keeps the rows' buttons aligned.
                      <Box w="9" flexShrink={0} />
                    )}
                    <IconButton
                      size="2xs"
                      variant={part.invert ? 'subtle' : 'ghost'}
                      colorPalette={part.invert ? 'orange' : 'gray'}
                      aria-label={`Invert part ${i + 1}`}
                      aria-pressed={part.invert}
                      title={
                        part.invert ? 'Inverted: it selects where it otherwise wouldn’t' : 'Invert this part alone'
                      }
                      onClick={() =>
                        onCommit(
                          editPart(i, { invert: !part.invert }),
                          `${title()}: mask ${name.toLowerCase()} ${part.invert ? 'not inverted' : 'inverted'}`,
                        )
                      }
                    >
                      <Contrast />
                    </IconButton>
                    <Popover.Root lazyMount unmountOnExit positioning={{ placement: 'bottom-end' }}>
                      <Popover.Trigger asChild>
                        <IconButton
                          size="2xs"
                          variant="ghost"
                          aria-label={`Settings of part ${i + 1}`}
                          title={settings[i] ? 'Opacity, feather, size…, and its place' : 'Opacity, and its place'}
                        >
                          <SlidersHorizontal />
                        </IconButton>
                      </Popover.Trigger>
                      <Portal>
                        <Popover.Positioner>
                          <Popover.Content w="60" borderWidth="1px">
                            <Popover.Body p="3">
                              <Stack gap="1.5">
                                <HStack justify="space-between">
                                  <Text textStyle="xs" fontWeight="medium" truncate>
                                    {i + 1}. {name}
                                  </Text>
                                  <HStack gap="0.5">
                                    <IconButton
                                      size="2xs"
                                      variant="ghost"
                                      aria-label={`Move part ${i + 1} up`}
                                      title="Move up: combined earlier"
                                      disabled={i === 0}
                                      onClick={() => movePart(i, i - 1)}
                                    >
                                      <ArrowUp />
                                    </IconButton>
                                    <IconButton
                                      size="2xs"
                                      variant="ghost"
                                      aria-label={`Move part ${i + 1} down`}
                                      title="Move down: combined later"
                                      disabled={i === parts.length - 1}
                                      onClick={() => movePart(i, i + 1)}
                                    >
                                      <ArrowDown />
                                    </IconButton>
                                  </HStack>
                                </HStack>
                                {settings[i] ? (
                                  <ShapeSettingsSliders
                                    settings={settings[i]!}
                                    onChange={(patch) => onChange(withSettings(i, patch))}
                                    onCommit={(patch, what) =>
                                      onCommit(withSettings(i, patch), `${title()}: mask shape ${what}`)
                                    }
                                  />
                                ) : (
                                  <ParamSlider
                                    label="Opacity"
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    scale={100}
                                    format={(v) => `${Math.round(v * 100)} %`}
                                    value={part.opacity}
                                    defaultValue={1}
                                    onChange={(v) => onChange(editPart(i, { opacity: v }))}
                                    onCommit={(v) =>
                                      onCommit(
                                        editPart(i, { opacity: v }),
                                        `${title()}: mask ${name.toLowerCase()} opacity`,
                                      )
                                    }
                                  />
                                )}
                              </Stack>
                            </Popover.Body>
                          </Popover.Content>
                        </Popover.Positioner>
                      </Portal>
                    </Popover.Root>
                    <IconButton
                      size="2xs"
                      variant="ghost"
                      aria-label={`Delete part ${i + 1}`}
                      onClick={() => removePart(i)}
                    >
                      <Trash2 />
                    </IconButton>
                  </HStack>
                  {range && (
                    <RangeSlider
                      config={rangeConfig(range.kind)}
                      value={range.range}
                      view={viewOf(range, i)}
                      onView={(v) => show(v && { part: range.kind, values: v === 'values', index: i })}
                      picking={picking === i}
                      onPicking={
                        isMapKind(range.kind)
                          ? null
                          : (on: boolean) => onUi({ pick: on ? { kind: 'maskRange', id, index: i } : null })
                      }
                      onChange={(r) => onChange(editPart(i, { range: r }))}
                      onCommit={(r) => onCommit(editPart(i, { range: r }), `${title()}: mask ${name.toLowerCase()}`)}
                    />
                  )}
                </Stack>
              );
            })}
          </Stack>
        )}
        {mapNotes.map(({ kind: k, note, state }) => (
          <HStack key={k} gap="2">
            <Text textStyle="2xs" color="fg.muted">
              {note}
            </Text>
            {state === 'failed' && (
              <Button size="2xs" variant="ghost" onClick={() => onRetryMap(k)}>
                Retry
              </Button>
            )}
          </HStack>
        ))}
        {/* Nothing to refine without parts (an inverted mask stays reachable). */}
        {(parts.length > 0 || mask.invert) && (
          <>
            <GroupTitle hint="The whole mask's edge and which side of it the module applies to">Refine</GroupTitle>
            <ParamSlider
              label="Feather"
              min={0}
              max={200}
              hardMax={1000}
              step={1}
              format={(v) => `${v.toFixed(0)} px`}
              {...bind('feather')}
            />
            <Switch.Root
              size="xs"
              colorPalette="orange"
              checked={mask.edgeAware}
              disabled={mask.feather <= 0}
              onCheckedChange={(d) => onCommit(edit({ edgeAware: d.checked }))}
              title={
                hasRanges
                  ? 'The feathered mask follows the image’s edges (a guided filter), rather than a plain blur. With ranges, the mask is computed with the spatial stages: edits before this module re-render like spatial edits.'
                  : 'The feathered edge follows the image’s edges (a guided filter), rather than a plain blur'
              }
            >
              <Switch.HiddenInput />
              <Switch.Control />
              <Switch.Label textStyle="2xs" color="fg.muted">
                Follow the image’s edges
              </Switch.Label>
            </Switch.Root>
            <Switch.Root
              size="xs"
              colorPalette="orange"
              checked={mask.invert}
              onCheckedChange={(d) => onCommit(edit({ invert: d.checked }))}
            >
              <Switch.HiddenInput />
              <Switch.Control />
              <Switch.Label textStyle="2xs" color="fg.muted">
                Invert
              </Switch.Label>
            </Switch.Root>
          </>
        )}
      </Stack>
    </Stack>
  );
}
