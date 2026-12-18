import { Box, Button, HStack, IconButton, Menu, Portal, Separator, Stack, Text } from '@chakra-ui/react';
import type { Engine } from './gpu/allowed.ts';
import { type FrameTimings, copyText, showTimings, timingsReport } from './timings.ts';
import { ChevronDown, Eye, Focus, Frame, Monitor, Pipette, SunMoon, Zap, ZoomIn } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { FIGURE_SPACE, SampleValues } from './PinnedSamples.tsx';
import { usePixelSample } from './picker.ts';
import type { ClipMode } from './protocol.ts';
import type { SaveStatus } from './useAutosave.ts';
import type { FastState } from './fastMode.ts';
import { PhotoStatus } from './PhotoStatus.tsx';
import { commandLabel } from '../lib/keys.ts';
import { ZEN_HIDE } from './zen.tsx';
import {
  DISPLAY_SPACE_NAMES,
  type DisplaySpace,
  p3Available,
  setDisplayChoice,
  useDisplaySpace,
} from './displaySpace.ts';

/** Clipping indicator settings; display options, not part of the recipe. */
export interface ClippingSettings {
  display: boolean;
  sensor: boolean;
  mode: ClipMode;
  zebra: boolean;
}

const DEFAULT_CLIPPING: ClippingSettings = { display: false, sensor: false, mode: 'anyChannel', zebra: false };

const MODES: { value: ClipMode; label: string }[] = [
  { value: 'anyChannel', label: 'Any channel' },
  { value: 'luminance', label: 'Luminance' },
  { value: 'saturation', label: 'Saturation (gamut)' },
];

/** Clipping settings, remembered across sessions. */
export function useClippingSettings() {
  const [settings, setSettings] = useState<ClippingSettings>(() => {
    try {
      return { ...DEFAULT_CLIPPING, ...JSON.parse(localStorage.getItem('developer.clipping') ?? '{}') };
    } catch {
      return DEFAULT_CLIPPING;
    }
  });
  useEffect(() => localStorage.setItem('developer.clipping', JSON.stringify(settings)), [settings]);
  const update = useCallback((patch: Partial<ClippingSettings>) => setSettings((s) => ({ ...s, ...patch })), []);
  return [settings, update] as const;
}

interface Props {
  /** Autosave state (library mode only). */
  save?: { status: SaveStatus; retry: () => void };
  /** Fast mode (roadmap 10.4), for a photo that has a fast copy: said by the save state's icon. */
  fast?: FastState | null;
  /** Zoomed in past the detail the fast copy has. */
  zoomedPast?: boolean;
  /** Render time of the last frame, if any. */
  ms: number | null;
  /** What ran the last frame's point operations, if known. */
  engine?: Engine | null;
  /** Where the last frame's time went, shown over the page with `?timings` (`timings.ts`). */
  timings?: FrameTimings | null;
  /** Zoom level (device pixels per full-resolution pixel), or null at fit. */
  zoom: number | null;
  /** The zoom level at fit. */
  fitScale: number;
  /** Set the zoom level (null: fit); unavailable (e.g. while cropping) if not given. */
  onZoom?: (scale: number | null) => void;
  clipping: ClippingSettings;
  onClippingChange: (patch: Partial<ClippingSettings>) => void;
  assessment: boolean;
  onAssessmentChange: (on: boolean) => void;
  /** Where the photo is in focus, over it (roadmap 8.9). */
  focus: boolean;
  onFocusChange: (on: boolean) => void;
  /** The colour picker's pipette: clicks on the image pin samples. */
  pipette?: boolean;
  onPipette?: () => void;
  /** The distraction-free view's button (`ZenButton`), after the view toggles. */
  zen?: React.ReactNode;
  /**
   * On a phone (roadmap 10.2): the save state, the render time and the zoom, and the view
   * toggles in a menu. No readout: nothing points at the image there.
   */
  compact?: boolean;
  /** Where it goes in the developer's grid. */
  gridArea?: string;
}

const SHOW_TIMINGS = showTimings();

/**
 * A frame's steps and their times (ms), over the top of the page (phones have no console
 * at hand), and a button copying a report of the last frames (`timingsReport`).
 */
function TimingsReadout({ timings }: { timings: FrameTimings }) {
  const space = useDisplaySpace();
  const [copied, setCopied] = useState<string | null>(null);
  const steps = Object.entries(timings.steps).filter(([, ms]) => ms >= 0.05);
  return (
    <HStack
      position="fixed"
      top="0"
      left="0"
      zIndex="max"
      bg="bg"
      color="fg"
      px="1"
      gap="2"
      textStyle="xs"
      data-timings
    >
      <Button
        size="2xs"
        variant="outline"
        onClick={() =>
          void copyText(timingsReport(DISPLAY_SPACE_NAMES[space])).then((ok) =>
            setCopied(ok ? 'Copied' : 'Copy failed'),
          )
        }
      >
        {copied ?? 'Copy info'}
      </Button>
      <Text userSelect="text" whiteSpace="pre-wrap">
        {steps.map(([name, ms]) => `${name} ${ms.toFixed(1)}`).join(' · ')}
      </Text>
    </HStack>
  );
}

/** What ran a frame's point operations, after its time. */
const ENGINE_LABELS: Record<Engine, string> = { gpu: 'GPU', pool: 'pool', cpu: 'CPU' };
const ENGINE_TITLES: Record<Engine, string> = {
  gpu: 'Colours and tones on the GPU',
  pool: 'Colours and tones on the processor, in parallel',
  cpu: 'Rendered on the processor',
};

/** A slim bar under the image: save state, render time and view toggles. */
export function StatusBar({
  save,
  fast,
  zoomedPast,
  ms,
  engine = null,
  timings = null,
  zoom,
  fitScale,
  onZoom,
  clipping,
  onClippingChange,
  assessment,
  onAssessmentChange,
  focus,
  onFocusChange,
  pipette,
  onPipette,
  zen,
  compact = false,
  gridArea,
}: Props) {
  const time = (
    <Text
      textStyle="2xs"
      color="fg.subtle"
      fontFamily="numeric"
      fontVariantNumeric="tabular-nums"
      px="1"
      title={engine ? ENGINE_TITLES[engine] : undefined}
      data-engine={engine ?? undefined}
      // The pixel readout goes first when the bar is narrow.
      css={compact ? undefined : { [`@container status-bar (width < ${TIME_FROM_PX}px)`]: { display: 'none' } }}
    >
      {/* Room for 5 digits, kept without a time: the readout after it doesn't move. */}
      {ms === null ? FIGURE_SPACE.repeat(8) : `${String(Math.round(ms)).padStart(5, FIGURE_SPACE)} ms`}
      {/* Kept the same width, as the time. */}
      {` ${engine ? ENGINE_LABELS[engine] : ''}`.padEnd(5, FIGURE_SPACE)}
    </Text>
  );
  const readout = timings && SHOW_TIMINGS && <TimingsReadout timings={timings} />;
  if (compact)
    return (
      <HStack
        h="10"
        px="2"
        gap="1"
        borderTopWidth="1px"
        bg="bg.panel"
        gridArea={gridArea}
        data-status-bar=""
        {...ZEN_HIDE}
      >
        <PhotoStatus save={save} fast={fast} zoomedPast={zoomedPast} />
        {time}
        {readout}
        <Box flex="1" />
        <ZoomMenu zoom={zoom} fitScale={fitScale} onZoom={onZoom} size="sm" />
        <ViewMenu
          clipping={clipping}
          onClippingChange={onClippingChange}
          assessment={assessment}
          onAssessmentChange={onAssessmentChange}
          focus={focus}
          onFocusChange={onFocusChange}
          pipette={pipette}
          onPipette={onPipette}
        />
      </HStack>
    );
  return (
    <HStack
      h="7"
      px="2"
      gap="1"
      borderTopWidth="1px"
      bg="bg.panel"
      flexShrink={0}
      gridArea={gridArea}
      data-status-bar=""
      // The view toggles drop their labels when the bar is narrow (`ToggleLabel`).
      css={{ containerType: 'inline-size', containerName: 'status-bar' }}
      {...ZEN_HIDE}
    >
      <PhotoStatus save={save} fast={fast} zoomedPast={zoomedPast} />
      {time}
      {readout}
      {onPipette && (
        <IconButton
          size="2xs"
          // On, it changes what a click on the image does: it must stand out.
          variant={pipette ? 'solid' : 'ghost'}
          colorPalette={pipette ? 'orange' : undefined}
          aria-label="Pin samples"
          aria-pressed={pipette}
          title={pipette ? 'Pin samples: click the image (I, Esc to stop)' : 'Pin samples (I)'}
          onClick={onPipette}
        >
          <Pipette />
        </IconButton>
      )}
      <PixelReadout />
      <ZoomMenu zoom={zoom} fitScale={fitScale} onZoom={onZoom} />
      <Separator orientation="vertical" h="4" mx="1" />
      <ViewToggles
        clipping={clipping}
        onClippingChange={onClippingChange}
        assessment={assessment}
        onAssessmentChange={onAssessmentChange}
        focus={focus}
        onFocusChange={onFocusChange}
      />
      <DisplaySpaceMenu />
      {zen}
    </HStack>
  );
}

/** Memoised: the bar around it updates with every frame. */
const ViewToggles = memo(function ViewToggles({
  clipping,
  onClippingChange,
  assessment,
  onAssessmentChange,
  focus,
  onFocusChange,
}: Pick<Props, 'clipping' | 'onClippingChange' | 'assessment' | 'onAssessmentChange' | 'focus' | 'onFocusChange'>) {
  return (
    <>
      <HStack gap="0">
        <Button
          size="2xs"
          variant={clipping.display ? 'subtle' : 'ghost'}
          title={`Display clipping: pixels the output can't show (O)${clipping.sensor ? '; sensor clipping on (Shift+O)' : ''}`}
          aria-label="Clipping"
          px="1.5"
          onClick={() => onClippingChange({ display: !clipping.display })}
        >
          <SunMoon />
          <ToggleLabel>Clipping</ToggleLabel>
          {/* Sensor clipping is in the menu: its icon says it's on. */}
          {clipping.sensor && <Zap aria-label="Sensor clipping on" data-sensor-clipping />}
        </Button>
        <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton aria-label="Clipping indicator options" size="2xs" variant="ghost" minW="5">
              <ChevronDown />
            </IconButton>
          </Menu.Trigger>
          <Portal>
            <Menu.Positioner>
              <Menu.Content minW="52">
                <Menu.CheckboxItem
                  value="display"
                  checked={clipping.display}
                  onCheckedChange={(checked) => onClippingChange({ display: checked })}
                >
                  <SunMoon /> Display clipping
                  <Menu.ItemCommand>O</Menu.ItemCommand>
                  <Menu.ItemIndicator />
                </Menu.CheckboxItem>
                <Menu.CheckboxItem
                  value="sensor"
                  title="Saturated photosites"
                  checked={clipping.sensor}
                  onCheckedChange={(checked) => onClippingChange({ sensor: checked })}
                >
                  <Zap /> Sensor clipping
                  <Menu.ItemCommand>{commandLabel('Shift+O')}</Menu.ItemCommand>
                  <Menu.ItemIndicator />
                </Menu.CheckboxItem>
                <Menu.Separator />
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>Display clipping</Menu.ItemGroupLabel>
                  <Menu.RadioItemGroup
                    value={clipping.mode}
                    onValueChange={(e) => onClippingChange({ mode: e.value as ClipMode, display: true })}
                  >
                    {MODES.map((m) => (
                      <Menu.RadioItem key={m.value} value={m.value}>
                        {m.label}
                        <Menu.ItemIndicator />
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioItemGroup>
                </Menu.ItemGroup>
                <Menu.Separator />
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>Indicators</Menu.ItemGroupLabel>
                  <Menu.RadioItemGroup
                    value={clipping.zebra ? 'zebra' : 'solid'}
                    onValueChange={(e) => onClippingChange({ zebra: e.value === 'zebra' })}
                  >
                    <Menu.RadioItem value="solid">
                      Solid
                      <Menu.ItemIndicator />
                    </Menu.RadioItem>
                    <Menu.RadioItem value="zebra">
                      Zebra
                      <Menu.ItemIndicator />
                    </Menu.RadioItem>
                  </Menu.RadioItemGroup>
                </Menu.ItemGroup>
              </Menu.Content>
            </Menu.Positioner>
          </Portal>
        </Menu.Root>
      </HStack>
      <Button
        size="2xs"
        variant={focus ? 'subtle' : 'ghost'}
        title="Focus: where the photo is sharp (Shift+F)"
        aria-label="Focus"
        px="1.5"
        onClick={() => onFocusChange(!focus)}
      >
        <Focus />
        <ToggleLabel>Focus</ToggleLabel>
      </Button>

      <Separator orientation="vertical" h="4" mx="1" />
      <Button
        size="2xs"
        variant={assessment ? 'subtle' : 'ghost'}
        title={`Colour assessment, ISO 12646 (${commandLabel('Ctrl+B')})`}
        aria-label="Assessment"
        px="1.5"
        onClick={() => onAssessmentChange(!assessment)}
      >
        <Frame />
        <ToggleLabel>Assessment</ToggleLabel>
      </Button>
    </>
  );
});

/** The view toggles in one menu, on a phone (`compact`). Memoised like them. */
const ViewMenu = memo(function ViewMenu({
  clipping,
  onClippingChange,
  assessment,
  onAssessmentChange,
  focus,
  onFocusChange,
  pipette,
  onPipette,
}: Pick<
  Props,
  | 'clipping'
  | 'onClippingChange'
  | 'assessment'
  | 'onAssessmentChange'
  | 'focus'
  | 'onFocusChange'
  | 'pipette'
  | 'onPipette'
>) {
  const on = clipping.display || clipping.sensor || focus || assessment || !!pipette;
  return (
    <Menu.Root positioning={{ placement: 'top-end' }} closeOnSelect={false}>
      <Menu.Trigger asChild>
        <Button size="sm" variant={on ? 'subtle' : 'ghost'} aria-label="View options">
          <Eye /> <ChevronDown />
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="56">
            {onPipette && (
              <Menu.CheckboxItem value="pipette" checked={!!pipette} onCheckedChange={onPipette}>
                <Pipette /> Pin samples
                <Menu.ItemIndicator />
              </Menu.CheckboxItem>
            )}
            <Menu.CheckboxItem
              value="clipping"
              checked={clipping.display}
              onCheckedChange={(checked) => onClippingChange({ display: checked })}
            >
              <SunMoon /> Clipping
              <Menu.ItemIndicator />
            </Menu.CheckboxItem>
            <Menu.CheckboxItem
              value="sensor"
              checked={clipping.sensor}
              onCheckedChange={(checked) => onClippingChange({ sensor: checked })}
            >
              <Zap /> Sensor clipping
              <Menu.ItemIndicator />
            </Menu.CheckboxItem>
            <Menu.CheckboxItem value="focus" checked={focus} onCheckedChange={onFocusChange}>
              <Focus /> Focus
              <Menu.ItemIndicator />
            </Menu.CheckboxItem>
            <Menu.CheckboxItem value="assessment" checked={assessment} onCheckedChange={onAssessmentChange}>
              <Frame /> Assessment
              <Menu.ItemIndicator />
            </Menu.CheckboxItem>
            <Menu.Separator />
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel>Display clipping</Menu.ItemGroupLabel>
              <Menu.RadioItemGroup
                value={clipping.mode}
                onValueChange={(e) => onClippingChange({ mode: e.value as ClipMode, display: true })}
              >
                {MODES.map((m) => (
                  <Menu.RadioItem key={m.value} value={m.value}>
                    {m.label}
                    <Menu.ItemIndicator />
                  </Menu.RadioItem>
                ))}
              </Menu.RadioItemGroup>
            </Menu.ItemGroup>
            <Menu.Separator />
            <DisplaySpaceItems />
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
});

/** The colour space the image is rendered for (`displaySpace.ts`), chosen here. Between the view toggles and zen. */
function DisplaySpaceMenu() {
  const space = useDisplaySpace();
  const name = DISPLAY_SPACE_NAMES[space];
  return (
    <Menu.Root positioning={{ placement: 'top-end' }}>
      <Menu.Trigger asChild>
        <Button
          size="2xs"
          variant="ghost"
          px="1.5"
          title={`Rendered for ${name}`}
          aria-label={`Colour space: ${name}`}
          data-display-space={space}
        >
          <Monitor />
          <ToggleLabel>{space === 'displayP3' ? 'P3' : 'sRGB'}</ToggleLabel>
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="48">
            <DisplaySpaceItems />
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/** The spaces to render for, as a menu's radio items: P3 disabled where it isn't available. */
function DisplaySpaceItems() {
  const space = useDisplaySpace();
  const p3 = p3Available();
  return (
    <Menu.ItemGroup>
      <Menu.ItemGroupLabel>Colour space</Menu.ItemGroupLabel>
      <Menu.RadioItemGroup value={space} onValueChange={(e) => setDisplayChoice(e.value as DisplaySpace)}>
        <Menu.RadioItem value="displayP3" disabled={!p3}>
          <Stack gap="0">
            <Text>Display P3</Text>
            {!p3 && (
              <Text textStyle="xs" color="fg.muted">
                Browser or screen not supported
              </Text>
            )}
          </Stack>
          <Menu.ItemIndicator />
        </Menu.RadioItem>
        <Menu.RadioItem value="srgb">
          sRGB
          <Menu.ItemIndicator />
        </Menu.RadioItem>
      </Menu.RadioItemGroup>
    </Menu.ItemGroup>
  );
}

/** A view toggle's label: only its icon (and title) when the bar is narrower than this. */
const LABELS_FROM_PX = 920;
/** The render time: hidden when the bar is narrower than this, for the readout. */
const TIME_FROM_PX = 720;

function ToggleLabel({ children }: { children: string }) {
  return (
    <Box as="span" css={{ [`@container status-bar (width < ${LABELS_FROM_PX}px)`]: { display: 'none' } }}>
      {children}
    </Box>
  );
}

/** Zoom levels offered in the menu, besides fit (device pixels per full-resolution pixel). */
const ZOOM_LEVELS = [0.5, 1, 2, 4, 8];

/** The zoom level, and a menu to set it. Memoised like the toggles. */
const ZoomMenu = memo(function ZoomMenu({
  zoom,
  fitScale,
  onZoom,
  size = '2xs',
}: Pick<Props, 'zoom' | 'fitScale' | 'onZoom'> & { size?: '2xs' | 'sm' }) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button
          size={size}
          variant={zoom === null ? 'ghost' : 'subtle'}
          disabled={!onZoom}
          title="Zoom: mouse wheel or pinch, double or middle click for 100 % on a point (again for fit), drag to pan"
          fontVariantNumeric="tabular-nums"
        >
          <ZoomIn /> {zoom === null ? 'Fit' : `${Math.round(zoom * 100)} %`} <ChevronDown />
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="28">
            <Menu.RadioItemGroup
              value={zoom === null ? 'fit' : String(zoom)}
              onValueChange={(e) => onZoom?.(e.value === 'fit' ? null : Number(e.value))}
            >
              <Menu.RadioItem value="fit">
                Fit
                <Menu.ItemIndicator />
              </Menu.RadioItem>
              {ZOOM_LEVELS.map((level) => (
                <Menu.RadioItem key={level} value={String(level)} disabled={level <= fitScale}>
                  {level * 100} %
                  <Menu.ItemIndicator />
                </Menu.RadioItem>
              ))}
            </Menu.RadioItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
});

/**
 * The colour picker's readout (roadmap 2.7): the pixel under the pointer, as shown
 * (8-bit RGB and CIE LCh) and in the scene (luminance before tone mapping, EV from middle
 * grey). It reads the sample store itself: the bar around it doesn't render again.
 */
function PixelReadout() {
  const sample = usePixelSample();
  return (
    <HStack
      flex="1"
      minW="0"
      gap="3"
      px="1"
      textStyle="2xs"
      color="fg.muted"
      fontFamily="numeric"
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
      overflow="hidden"
      data-pixel-readout={sample ? '' : undefined}
    >
      {sample && <SampleValues sample={sample} />}
    </HStack>
  );
}
