import { Box, Button, Center, HStack, IconButton, Menu, Portal, Separator, Spinner, Text } from '@chakra-ui/react';
import { ChevronDown, CloudAlert, CloudCheck, Eye, Focus, Frame, Pipette, SunMoon, Zap, ZoomIn } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { FIGURE_SPACE, SampleValues } from './PinnedSamples.tsx';
import { usePixelSample } from './picker.ts';
import type { ClipMode } from './protocol.ts';
import type { SaveStatus } from './useAutosave.ts';
import { commandLabel } from '../lib/keys.ts';
import { ZEN_HIDE } from './zen.tsx';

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
  /** Render time of the last frame, if any. */
  ms: number | null;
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

/** A slim bar under the image: save state, render time and view toggles. */
export function StatusBar({
  save,
  ms,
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
    <Text textStyle="2xs" color="fg.subtle" fontFamily="numeric" fontVariantNumeric="tabular-nums" px="1">
      {/* Room for 5 digits, kept without a time: the readout after it doesn't move. */}
      {ms === null ? FIGURE_SPACE.repeat(8) : `${String(Math.round(ms)).padStart(5, FIGURE_SPACE)} ms`}
    </Text>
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
        {save && <SaveIndicator {...save} />}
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
      {save && <SaveIndicator {...save} />}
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
          title="Display clipping: pixels the output can't show (O)"
          onClick={() => onClippingChange({ display: !clipping.display })}
        >
          <SunMoon /> Clipping
        </Button>
        <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton aria-label="Clipping indicator options" size="2xs" variant="ghost" minW="5">
              <ChevronDown />
            </IconButton>
          </Menu.Trigger>
          <Portal>
            <Menu.Positioner>
              <Menu.Content minW="44">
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
        variant={clipping.sensor ? 'subtle' : 'ghost'}
        title="Sensor clipping: saturated photosites (Shift+O)"
        aria-label="Sensor"
        px="1.5"
        onClick={() => onClippingChange({ sensor: !clipping.sensor })}
      >
        <Zap />
        <ToggleLabel>Sensor</ToggleLabel>
      </Button>
      <Button
        size="2xs"
        variant={focus ? 'subtle' : 'ghost'}
        title="Focus: where the photo is sharp (F)"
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
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
});

/** A view toggle's label: only its icon (and title) when the bar is narrower than this. */
const LABELS_FROM_PX = 920;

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

/** Only show the saving state once a save has taken this long. */
const SAVING_DELAY_MS = 1000;

/** A fixed-size icon, so state changes don't move anything. */
function SaveIndicator({ status, retry }: { status: SaveStatus; retry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (status !== 'saving') return;
    const timer = setTimeout(() => setSlow(true), SAVING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [status]);

  if (status === 'error' || status === 'conflict') {
    const conflict = status === 'conflict';
    return (
      <IconButton
        aria-label={conflict ? 'Changed elsewhere — reload' : 'Not saved — retry'}
        title={conflict ? 'This version changed elsewhere — click to reload' : 'Not saved — click to retry'}
        size="2xs"
        variant="ghost"
        color="fg.error"
        minW="5"
        onClick={conflict ? () => location.reload() : retry}
      >
        <CloudAlert />
      </IconButton>
    );
  }
  const saving = status === 'saving' && slow;
  return (
    <Center
      boxSize="5"
      color="fg.subtle"
      title={saving ? 'Saving…' : 'All changes saved'}
      aria-label={saving ? 'Saving' : 'Saved'}
    >
      {saving ? <Spinner size="xs" borderWidth="1.5px" /> : <CloudCheck size={14} />}
    </Center>
  );
}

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
