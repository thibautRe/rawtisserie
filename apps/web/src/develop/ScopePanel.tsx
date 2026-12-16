import { Box, Button, ButtonGroup, HStack, Heading, IconButton } from '@chakra-ui/react';
import { Activity, ChevronDown, ChevronRight, Columns3, Crosshair, type LucideIcon, X } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { marked, useSamples } from './picker.ts';
import {
  SCOPE_BG,
  SCOPE_MODES,
  SKIN_TONE_ANGLE,
  type ScopeMode,
  VECTORSCOPE_ZOOMS,
  lumaOf,
  vectorscopePoint,
} from './scopes.ts';

/** Scope settings; display options, not part of the recipe. */
export interface ScopeSettings {
  open: boolean;
  mode: ScopeMode;
  /** Vectorscope magnification (`VECTORSCOPE_ZOOMS`). */
  zoom: number;
  /** The waveform shows luma rather than the channels. */
  luma: boolean;
}

const DEFAULT_SCOPE: ScopeSettings = { open: true, mode: 'waveform', zoom: 1, luma: false };

/** Scope settings, remembered across sessions. */
export function useScopeSettings() {
  const [settings, setSettings] = useState<ScopeSettings>(() => {
    try {
      const saved = { ...DEFAULT_SCOPE, ...JSON.parse(localStorage.getItem('developer.scope') ?? '{}') };
      if (!SCOPE_MODES.includes(saved.mode)) return DEFAULT_SCOPE;
      saved.luma = saved.luma === true;
      return VECTORSCOPE_ZOOMS.includes(saved.zoom) ? saved : { ...saved, zoom: 1 };
    } catch {
      return DEFAULT_SCOPE;
    }
  });
  useEffect(() => localStorage.setItem('developer.scope', JSON.stringify(settings)), [settings]);
  const update = useCallback((patch: Partial<ScopeSettings>) => setSettings((s) => ({ ...s, ...patch })), []);
  return [settings, update] as const;
}

/** Height of a scope `width` CSS pixels wide. */
export const scopeHeight = (mode: ScopeMode, width: number) =>
  mode === 'vectorscope' ? width : Math.round(width * 0.6);

const MODES: { mode: ScopeMode; label: string; icon: LucideIcon }[] = [
  { mode: 'waveform', label: 'Waveform', icon: Activity },
  { mode: 'parade', label: 'RGB parade', icon: Columns3 },
  { mode: 'vectorscope', label: 'Vectorscope', icon: Crosshair },
];

const LINE = 'rgba(255, 255, 255, 0.16)';
/** Levels marked on the waveforms (dashed: 25 and 75 %), in %; 0 and 100 are the frame's edges. */
const LEVELS = [25, 50, 75];

function WaveformGraticule({ width, height, parade }: { width: number; height: number; parade: boolean }) {
  return (
    <>
      {LEVELS.map((l) => {
        const y = Math.round((1 - l / 100) * (height - 1)) + 0.5;
        return (
          <line key={l} x1={0} x2={width} y1={y} y2={y} stroke={LINE} strokeDasharray={l % 50 ? '2 3' : undefined} />
        );
      })}
      {parade &&
        [1, 2].map((i) => {
          const x = Math.round((i * width) / 3) + 0.5;
          return <line key={i} x1={x} x2={x} y1={0} y2={height} stroke={LINE} />;
        })}
    </>
  );
}

/** The primaries and secondaries (their 100 % targets). */
const TARGETS: { label: string; rgb: [number, number, number]; color: string }[] = [
  { label: 'R', rgb: [1, 0, 0], color: '#ff6060' },
  { label: 'Yl', rgb: [1, 1, 0], color: '#ffff60' },
  { label: 'G', rgb: [0, 1, 0], color: '#60ff60' },
  { label: 'Cy', rgb: [0, 1, 1], color: '#60ffff' },
  { label: 'B', rgb: [0, 0, 1], color: '#8080ff' },
  { label: 'Mg', rgb: [1, 0, 1], color: '#ff60ff' },
];

/**
 * The 100 % targets are small circles; beyond the edge (zoomed in), a tick on the rim
 * in their direction.
 */
function VectorscopeGraticule({ size, zoom }: { size: number; zoom: number }) {
  const c = size / 2;
  const s = Math.max(1.5, size * 0.011);
  const inside = (x: number, y: number) => Math.hypot(x - c, y - c) < c - s;
  const angle = (SKIN_TONE_ANGLE * Math.PI) / 180;
  return (
    <>
      <circle cx={c} cy={c} r={c - 0.5} fill="none" stroke={LINE} />
      <circle cx={c} cy={c} r={c / 2} fill="none" stroke={LINE} strokeDasharray="2 3" />
      <line x1={c} x2={c} y1={0} y2={size} stroke={LINE} strokeDasharray="2 3" />
      <line x1={0} x2={size} y1={c} y2={c} stroke={LINE} strokeDasharray="2 3" />
      <line
        x1={c}
        y1={c}
        x2={c + Math.cos(angle) * (c - 1)}
        y2={c - Math.sin(angle) * (c - 1)}
        stroke="rgba(255, 200, 150, 0.35)"
      >
        <title>Skin tones</title>
      </line>
      {TARGETS.map(({ label, rgb, color }) => {
        const [x, y] = vectorscopePoint(...rgb, size, zoom);
        // Unit vector from the centre towards the colour.
        const d = Math.hypot(x - c, y - c) || 1;
        const ux = (x - c) / d;
        const uy = (y - c) / d;
        return (
          <g key={label} stroke={color} strokeOpacity={0.6} fill="none">
            {inside(x, y) ? (
              <circle cx={x} cy={y} r={s} />
            ) : (
              <line x1={c + ux * (c - s * 2.5)} y1={c + uy * (c - s * 2.5)} x2={c + ux * c} y2={c + uy * c} />
            )}
          </g>
        );
      })}
    </>
  );
}

interface Props {
  settings: ScopeSettings;
  onChange: (patch: Partial<ScopeSettings>) => void;
  /** Size of the scope, in CSS pixels. */
  width: number;
  height: number;
  /** Where the developer puts the scope of each new frame. */
  canvasRef: React.Ref<HTMLCanvasElement>;
  /** On a phone (roadmap 10.2): the panel has a close button instead of folding. */
  onClose?: () => void;
}

/**
 * Waveform, RGB parade or vectorscope of the displayed image, above the history.
 * Memoised: new frames only reach its canvas, so a drag leaves it alone.
 */
export const ScopePanel = memo(function ScopePanel({ settings, onChange, width, height, canvasRef, onClose }: Props) {
  const { open, mode, zoom } = settings;
  return (
    <Box flexShrink={0} borderBottomWidth="1px">
      <HStack justify="space-between" px="3" h="10" gap="1">
        {onClose ? (
          // On a phone, in the controls' place: closed, not folded.
          <Heading
            size="xs"
            fontSize="2xs"
            fontFamily="label"
            textTransform="uppercase"
            letterSpacing="wider"
            color="fg.muted"
          >
            Scopes
          </Heading>
        ) : (
          <HStack
            asChild
            gap="1"
            color="fg.muted"
            cursor="pointer"
            aria-expanded={open}
            title={open ? 'Hide scopes' : 'Show scopes'}
          >
            <button type="button" onClick={() => onChange({ open: !open })}>
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <Heading
                size="xs"
                fontSize="2xs"
                fontFamily="label"
                textTransform="uppercase"
                letterSpacing="wider"
                color="fg.muted"
              >
                Scopes
              </Heading>
            </button>
          </HStack>
        )}
        <HStack gap="2">
          {/* Options of the scope shown, apart from the group choosing it. */}
          {open && mode === 'waveform' && (
            <Button
              size="2xs"
              variant="ghost"
              px="1"
              // As wide whichever it says, so the buttons beside it don't move.
              minW="3em"
              fontFamily="numeric"
              aria-label="Luminance"
              aria-pressed={settings.luma}
              title={settings.luma ? 'Show each channel' : 'Show luminance only'}
              onClick={() => onChange({ luma: !settings.luma })}
            >
              {settings.luma ? 'Y' : 'RGB'}
            </Button>
          )}
          {open && mode === 'vectorscope' && (
            <Button
              size="2xs"
              variant="ghost"
              px="1"
              minW="0"
              fontFamily="numeric"
              fontVariantNumeric="tabular-nums"
              title={zoom === 1 ? 'Zoom in on low saturations' : 'Show all saturations'}
              onClick={() => onChange({ zoom: zoom === 1 ? 2 : 1 })}
            >
              {zoom}×
            </Button>
          )}
          {/* The active mode subtle, as the UI's other toggles: orange is for tools and the primary action. */}
          <ButtonGroup size="2xs" variant="ghost" attached>
            {MODES.map(({ mode: m, label, icon: Icon }) => {
              const on = open && mode === m;
              return (
                <IconButton
                  key={m}
                  aria-label={label}
                  aria-pressed={on}
                  title={label}
                  variant={on ? 'subtle' : 'ghost'}
                  onClick={() => onChange({ mode: m, open: true })}
                >
                  <Icon />
                </IconButton>
              );
            })}
          </ButtonGroup>
          {onClose && (
            <IconButton size={{ base: 'sm', md: '2xs' }} variant="ghost" aria-label="Close scopes" onClick={onClose}>
              <X />
            </IconButton>
          )}
        </HStack>
      </HStack>
      {open && width > 0 && (
        <Box px="2" pb="2">
          <Box
            position="relative"
            style={{ width, height }}
            bg={`rgb(${SCOPE_BG} ${SCOPE_BG} ${SCOPE_BG})`}
            borderRadius="sm"
            overflow="hidden"
            title={mode === 'vectorscope' ? 'Double or middle click to zoom' : undefined}
            onMouseDown={(e) => {
              if (e.button !== 1 || mode !== 'vectorscope') return;
              // No autoscroll.
              e.preventDefault();
              onChange({ zoom: zoom === 1 ? 2 : 1 });
            }}
            onDoubleClick={(e) => {
              if (mode !== 'vectorscope') return;
              e.preventDefault();
              onChange({ zoom: zoom === 1 ? 2 : 1 });
            }}
          >
            {/* A new canvas per mode: the last scope of another mode is never stretched into it. */}
            <canvas
              key={mode}
              ref={canvasRef}
              data-scope-view
              style={{ width: '100%', height: '100%', display: 'block' }}
            />
            <ScopeMarker mode={mode} width={width} height={height} zoom={zoom} luma={settings.luma} />
            <svg
              width={width}
              height={height}
              style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              aria-hidden
            >
              {mode === 'vectorscope' ? (
                <VectorscopeGraticule size={Math.min(width, height)} zoom={zoom} />
              ) : (
                <WaveformGraticule width={width} height={height} parade={mode === 'parade'} />
              )}
            </svg>
          </Box>
        </Box>
      )}
    </Box>
  );
});

/** The channels' colours on the scopes' markers. */
const CHANNEL_COLORS = ['#ff6060', '#60ff60', '#8080ff'] as const;

/** A pin's number beside its marker, outlined so that it reads over the trace. */
function PinLabel({ x, y, pin }: { x: number; y: number; pin: number }) {
  return (
    <text
      x={x}
      y={y}
      fontSize={9}
      fontFamily="var(--chakra-fonts-numeric)"
      fill="white"
      stroke="black"
      strokeWidth={2.5}
      strokeOpacity={0.7}
      paintOrder="stroke"
    >
      {pin}
    </text>
  );
}

/**
 * Where the pixel under the pointer, and the pinned ones (numbered), are on the scope
 * (the colour picker, roadmap 2.7): their column and levels on the waveforms, their
 * colour on the vectorscope. Reads the sample store itself, so the memoised panel around
 * it doesn't render again.
 */
function ScopeMarker({
  mode,
  width,
  height,
  zoom,
  luma,
}: {
  mode: ScopeMode;
  width: number;
  height: number;
  zoom: number;
  luma: boolean;
}) {
  const all = marked(useSamples());
  if (!all.length) return null;
  const marks = all.map(({ value: sample, pin }, n) => {
    const [r, g, b] = sample.display;
    if (mode === 'vectorscope') {
      const size = Math.min(width, height);
      const [x, y] = vectorscopePoint(r / 255, g / 255, b / 255, size, zoom);
      const [cx, cy] = [x + (width - size) / 2, y + (height - size) / 2];
      const radius = pin ? 3.5 : 4.5;
      return (
        <g key={n}>
          <circle cx={cx} cy={cy} r={radius} fill="none" stroke="black" strokeOpacity={0.6} strokeWidth={3} />
          <circle cx={cx} cy={cy} r={radius} fill="none" stroke="white" strokeWidth={1.5} />
          {pin && <PinLabel x={cx + 5} y={cy - 4} pin={pin} />}
        </g>
      );
    }
    const level = (v: number) => (1 - v / 255) * (height - 1) + 0.5;
    const sections = mode === 'parade' ? 3 : 1;
    const w = width / sections;
    const half = pin ? 3.5 : 5;
    return (
      <g key={n}>
        {(mode === 'waveform' && luma ? [lumaOf(r, g, b)] : [r, g, b]).map((v, k, levels) => {
          const x = (mode === 'parade' ? k * w : 0) + sample.at[0] * w;
          const y = level(v);
          return (
            <g key={k}>
              {!pin && (mode === 'parade' || k === 0) && (
                <line x1={x} x2={x} y1={0} y2={height} stroke="white" strokeOpacity={0.25} strokeDasharray="2 3" />
              )}
              <line x1={x - half} x2={x + half} y1={y} y2={y} stroke="black" strokeOpacity={0.6} strokeWidth={3.5} />
              <line
                x1={x - half}
                x2={x + half}
                y1={y}
                y2={y}
                stroke={levels.length === 1 ? 'white' : CHANNEL_COLORS[k]}
                strokeWidth={1.5}
              />
              {pin && (mode === 'parade' || k === 0) && <PinLabel x={x + 5} y={Math.max(9, y - 3)} pin={pin} />}
            </g>
          );
        })}
      </g>
    );
  });
  return (
    <svg
      width={width}
      height={height}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 1 }}
      aria-hidden
      data-scope-marker
    >
      {marks}
    </svg>
  );
}
