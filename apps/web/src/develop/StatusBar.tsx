import {
  Box,
  Button,
  HStack,
  IconButton,
  Menu,
  Popover,
  Portal,
  Separator,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import { type Engine, setGpuAllowed, useGpuAllowed } from './gpu/allowed.ts';
import { copyText, recentGpuFault, timingsReport } from './timings.ts';
import { ChevronDown, Eye, Focus, Frame, Monitor, Pipette, SunMoon, Zap, ZoomIn } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { FIGURE_SPACE, SampleValues } from './PinnedSamples.tsx';
import { usePixelSample } from './picker.ts';
import type { ClipMode } from './protocol.ts';
import type { SaveStatus } from './useAutosave.ts';
import type { FastState } from './fastMode.ts';
import { PhotoStatus } from './PhotoStatus.tsx';
import { FOCUS_SHORTCUT, commandLabel } from '../lib/keys.ts';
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

/**
 * Where the last frames' time went (`timingsReport`): opened from the render time, for
 * measuring a browser or a device, and copied to be sent. And whether the GPU is used.
 */
function TimingsPanel({ engine }: { engine: Engine | null }) {
  const space = useDisplaySpace();
  const [copied, setCopied] = useState<string | null>(null);
  const gpuOn = useGpuAllowed();
  const fault = recentGpuFault();
  const report = timingsReport(DISPLAY_SPACE_NAMES[space]);
  return (
    <Stack gap="2">
      {engine && (
        <Text textStyle="sm">
          Last frame: {ENGINE_LABELS[engine]}{' '}
          <Text as="span" color="fg.muted">
            ({ENGINE_TITLES[engine]})
          </Text>
        </Text>
      )}
      <Stack gap="1">
        <Switch.Root
          size="xs"
          colorPalette="orange"
          alignSelf="start"
          checked={gpuOn}
          onCheckedChange={(d) => setGpuAllowed(d.checked)}
        >
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>Use the graphics card (GPU)</Switch.Label>
        </Switch.Root>
        <Text textStyle="xs" color="fg.muted">
          {gpuOn && fault
            ? 'Its colours were wrong on this device, so colours and tones are rendered on the processor.'
            : 'Faster. Switch it off if the image looks wrong. Kept on this device.'}
        </Text>
      </Stack>
      <Text textStyle="xs" color="fg.muted">
        Where the last frames' time went, in ms: each step's median and slowest.
      </Text>
      <Box
        as="pre"
        textStyle="2xs"
        fontFamily="mono"
        whiteSpace="pre-wrap"
        wordBreak="break-word"
        userSelect="text"
        maxH="60vh"
        overflowY="auto"
        data-timings
      >
        {report}
      </Box>
      <Button
        size="xs"
        variant="outline"
        alignSelf="start"
        onClick={() => void copyText(report).then((ok) => setCopied(ok ? 'Copied' : 'Copy failed'))}
      >
        {copied ?? 'Copy info'}
      </Button>
    </Stack>
  );
}

/** What ran a frame's point operations, said in the timings. */
const ENGINE_LABELS: Record<Engine, string> = { gpu: 'GPU', pool: 'pool', cpu: 'CPU' };
const ENGINE_TITLES: Record<Engine, string> = {
  gpu: 'colours and tones on the GPU',
  pool: 'colours and tones on the processor, in parallel',
  cpu: 'rendered on the processor',
};

/** A slim bar under the image: save state, render time and view toggles. */
export function StatusBar({
  save,
  fast,
  zoomedPast,
  ms,
  engine = null,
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
    <Popover.Root lazyMount unmountOnExit positioning={{ placement: 'top-start' }}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          size="2xs"
          h="auto"
          minW="0"
          px="1"
          textStyle="2xs"
          fontWeight="normal"
          color="fg.subtle"
          fontFamily="numeric"
          fontVariantNumeric="tabular-nums"
          title="Render time: where it went"
          data-engine={engine ?? undefined}
          // The pixel readout goes first when the bar is narrow.
          css={compact ? undefined : { [`@container status-bar (width < ${TIME_FROM_PX}px)`]: { display: 'none' } }}
        >
          {/* Room for 5 digits, kept without a time: the readout after it doesn't move. */}
          {ms === null ? FIGURE_SPACE.repeat(8) : `${String(Math.round(ms)).padStart(5, FIGURE_SPACE)} ms`}
        </Button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content w="sm" maxW="calc(100vw - 1rem)" borderWidth="1px">
            <Popover.Body p="3">
              <TimingsPanel engine={engine} />
            </Popover.Body>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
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
        title={`Focus: where the photo is sharp (${commandLabel(FOCUS_SHORTCUT)})`}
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
