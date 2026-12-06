/** Colour calibration: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Box, Button, HStack, IconButton, Menu, NativeSelect, Portal, Switch, Tabs, Text } from '@chakra-ui/react';
import {
  ADAPTATIONS,
  type Adaptation,
  FLUORESCENTS,
  type Fluorescent,
  ILLUMINANTS,
  type Illuminant,
  LEDS,
  type Led,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  type Xy,
  hueChromaToXy,
  asShotTemperature,
  mixerWhite,
  setTemperature,
  switchIlluminant,
  xyToHueChroma,
} from '@rawtisserie/pipeline';
import { ChevronDown, ChevronRight, Pipette, WandSparkles } from 'lucide-react';
import { Fragment } from 'react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import type { IlluminantDetection } from '../../protocol.ts';
import {
  CALIBRATION_PAGE_LABELS,
  CALIBRATION_PAGES,
  type CalibrationPage,
  CHANNELS,
  OUTPUT_GROUPS,
} from '../../panelCatalog.ts';
import { tracks } from '../../slider.ts';
import { SelectRow } from '../chrome.tsx';
import {
  ADAPTATION_LABELS,
  CALIBRATION_PAGE_KEYS,
  CALIBRATION_PAGE_TITLES,
  CHANNEL_TRACKS,
  FLUORESCENT_LABELS,
  ILLUMINANT_LABELS,
  LED_LABELS,
  NORMALIZE_KEYS,
  TEMPERATURE_SOFT,
  TEMPERATURE_TRACK,
  type Calibration,
} from '../calibration.ts';
import { type MixerTarget } from '../mixer.ts';
import { type ControlsProps, type Editor, type ModulePanelProps, usePanel } from '../panel.ts';

type CalibrationEditor = Editor<'colorCalibration'>;
type Channels = 'red' | 'green' | 'blue' | 'colorfulness' | 'brightness' | 'grey';
import { MixerControls } from '../MixerControls.tsx';

export function ColorCalibrationControls({
  e,
  asShotIlluminant,
  detecting,
}: ControlsProps<'colorCalibration', Pick<ModulePanelProps, 'asShotIlluminant' | 'detecting'>>) {
  const { latest, angles, setAngle } = usePanel();
  /** Props for a slider bound to one coefficient of a colour calibration array. */
  function bindChannel(e: CalibrationEditor, key: Channels, i: number) {
    const with_ = (v: number) => e.edit({ [key]: e.current()[key].map((c, j) => (j === i ? v : c)) });
    return {
      value: e.values[key][i]!,
      defaultValue: e.defaults[key][i]!,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /**
   * The custom illuminant's hue and chroma. Without chroma the light has no hue: the last
   * one set is kept, so that the hue can be chosen before the chroma.
   */
  function hueChroma(id: string, p: Calibration) {
    const hc = xyToHueChroma([p.x, p.y]);
    return hc.chroma < 0.05 ? { hue: angles.current[id]?.illuminantHue ?? 0, chroma: 0 } : hc;
  }

  /** Props for the custom illuminant's hue (degrees) or chroma sliders, which set its x and y. */
  function bindHueChroma(e: CalibrationEditor, key: 'hue' | 'chroma') {
    const with_ = (v: number) => {
      const hc = { ...hueChroma(e.id, e.current()), [key]: v };
      setAngle(e.id, 'illuminantHue', hc.hue);
      const [x, y] = hueChromaToXy(hc.hue, hc.chroma).map((c) => Math.round(c * 1e4) / 1e4) as Xy;
      return e.edit({ x, y });
    };
    return {
      value: hueChroma(e.id, e.values)[key],
      defaultValue: key === 'hue' ? 0 : xyToHueChroma([e.defaults.x, e.defaults.y]).chroma,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Colour calibration's mixer. */
  function calibrationMixer(e: CalibrationEditor): MixerTarget {
    return {
      id: e.id,
      keyPrefix: '',
      white: mixerWhite(e.values),
      values: e.values,
      current: () => {
        const p = e.current();
        return { white: mixerWhite(p), rows: p };
      },
      edit: (rows) => e.edit(rows),
      set: (rows) => e.set(rows),
    };
  }

  /** A "normalize" switch for a colour calibration page. */
  const normalizeSwitch = (e: CalibrationEditor, page: Channels, hint: string) => {
    const key = NORMALIZE_KEYS[page];
    return (
      <Switch.Root
        size="xs"
        colorPalette="orange"
        checked={e.values[key]}
        onCheckedChange={(d) => e.set({ [key]: d.checked })}
        title={hint}
      >
        <Switch.HiddenInput />
        <Switch.Control />
        <Switch.Label textStyle="2xs" color="fg.muted">
          Normalize
        </Switch.Label>
      </Switch.Root>
    );
  };

  const page = e.view.calibration;
  const v = e.values;
  const asShotStart = v.illuminant === 'asShot' ? asShotTemperature(asShotIlluminant) : null;
  // Handlers read the instance and the as-shot light when called (sliders keep their first ones).
  const temperaturePatch = (t: number) => setTemperature(e.current(), t, latest.current.asShotIlluminant);
  const adapts = v.illuminant === 'asShot' || v.adaptation !== 'none';
  const picksNeutral = e.pick?.kind === 'neutral';
  const modified = (p: CalibrationPage) =>
    CALIBRATION_PAGE_KEYS[p].some((k) => JSON.stringify(v[k]) !== JSON.stringify(e.defaults[k]));
  return (
    <>
      {/* Tabs, not a select: they choose what the panel shows, not the image. */}
      <Tabs.Root
        size="sm"
        variant="line"
        value={page}
        onValueChange={(d) => e.setView({ calibration: d.value as CalibrationPage })}
      >
        <Tabs.List aria-label="Color calibration tabs" gap="0">
          {CALIBRATION_PAGES.map((p) => (
            <Tabs.Trigger
              key={p}
              value={p}
              title={CALIBRATION_PAGE_TITLES[p]}
              h="7"
              px="1.5"
              flex="auto"
              justifyContent="center"
              textStyle="2xs"
              position="relative"
            >
              {CALIBRATION_PAGE_LABELS[p]}
              {modified(p) && (
                <Box
                  position="absolute"
                  top="1"
                  right="0.5"
                  boxSize="1"
                  borderRadius="full"
                  bg="orange.solid"
                  aria-label="modified"
                />
              )}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      {page === 'illuminant' && (
        <>
          {adapts && (
            <>
              <HStack gap="1.5">
                <SelectRow label="Illuminant">
                  {(id) => (
                    <NativeSelect.Root size="xs" flex="1">
                      <NativeSelect.Field
                        id={id}
                        value={v.illuminant}
                        onChange={(ev) =>
                          e.set(switchIlluminant(e.current(), ev.target.value as Illuminant, asShotIlluminant))
                        }
                      >
                        {ILLUMINANTS.map((i) => (
                          <option key={i} value={i}>
                            {ILLUMINANT_LABELS[i]}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  )}
                </SelectRow>
                <Menu.Root
                  lazyMount
                  unmountOnExit
                  onSelect={(d) => latest.current.onDetectIlluminant(e.id, d.value as IlluminantDetection)}
                >
                  <Menu.Trigger asChild>
                    <IconButton
                      aria-label="Detect the illuminant"
                      title="Detect the light from the image (like Ansel's AI detection)"
                      size="2xs"
                      variant="outline"
                      disabled={!e.enabled}
                      loading={detecting === e.id}
                    >
                      <WandSparkles />
                    </IconButton>
                  </Menu.Trigger>
                  <Portal>
                    <Menu.Positioner>
                      <Menu.Content minW="48">
                        <Menu.Item value="surfaces">Detect from surfaces</Menu.Item>
                        <Menu.Item value="edges">Detect from edges</Menu.Item>
                      </Menu.Content>
                    </Menu.Positioner>
                  </Portal>
                </Menu.Root>
                <IconButton
                  aria-label="Pick a neutral area"
                  title={
                    picksNeutral
                      ? 'Click or drag over something that should be neutral: gray, white or black (Esc to stop)'
                      : 'Pick the light from an area that should be neutral (gray, white or black)'
                  }
                  size="2xs"
                  variant={picksNeutral ? 'solid' : 'outline'}
                  colorPalette={picksNeutral ? 'orange' : undefined}
                  aria-pressed={picksNeutral}
                  disabled={!e.enabled}
                  onClick={() =>
                    latest.current.onShapeUi({ pick: picksNeutral ? null : { kind: 'neutral', id: e.id } })
                  }
                >
                  <Pipette />
                </IconButton>
              </HStack>
              {/* Under "as shot" too, at the camera light's temperature: dragging it
                  switches to daylight or black body. The same slider stays mounted
                  through the switch, so the drag goes on. */}
              {(v.illuminant === 'daylight' || v.illuminant === 'blackBody' || asShotStart) && (
                <ParamSlider
                  label="Temperature"
                  min={TEMPERATURE_SOFT[0]}
                  max={TEMPERATURE_SOFT[1]}
                  hardMin={TEMPERATURE_MIN}
                  hardMax={TEMPERATURE_MAX}
                  step={10}
                  track={TEMPERATURE_TRACK}
                  format={(t) => `${t.toFixed(0)} K`}
                  {...e.bind('temperature')}
                  value={asShotStart?.temperature ?? v.temperature}
                  onChange={(t) => latest.current.onChange(e.edit(temperaturePatch(t)))}
                  onCommit={(t) => latest.current.onCommit(e.edit(temperaturePatch(t)))}
                />
              )}
              {v.illuminant === 'fluorescent' && (
                <NativeSelect.Root size="xs">
                  <NativeSelect.Field
                    value={v.fluorescent}
                    onChange={(ev) => e.set({ fluorescent: ev.target.value as Fluorescent })}
                    aria-label="Fluorescent illuminant"
                  >
                    {FLUORESCENTS.map((f) => (
                      <option key={f} value={f}>
                        {FLUORESCENT_LABELS[f]}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
              {v.illuminant === 'led' && (
                <NativeSelect.Root size="xs">
                  <NativeSelect.Field
                    value={v.led}
                    onChange={(ev) => e.set({ led: ev.target.value as Led })}
                    aria-label="LED illuminant"
                  >
                    {LEDS.map((l) => (
                      <option key={l} value={l}>
                        {LED_LABELS[l]}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
              {v.illuminant === 'custom' && (
                <>
                  <ParamSlider
                    label="Hue"
                    min={0}
                    max={360}
                    step={0.1}
                    track={tracks.hue(180)}
                    format={(h) => `${h.toFixed(1)}°`}
                    {...bindHueChroma(e, 'hue')}
                  />
                  <ParamSlider
                    label="Chroma"
                    min={0}
                    max={100}
                    hardMax={200}
                    step={0.5}
                    format={(c) => c.toFixed(1)}
                    {...bindHueChroma(e, 'chroma')}
                  />
                </>
              )}
            </>
          )}
          <Button
            size="2xs"
            variant="ghost"
            alignSelf="start"
            px="0"
            onClick={() => e.setView({ calibrationAdvanced: !e.view.calibrationAdvanced })}
          >
            {e.view.calibrationAdvanced ? <ChevronDown /> : <ChevronRight />} Adaptation and gamut
          </Button>
          {e.view.calibrationAdvanced && (
            <>
              <SelectRow label="Adaptation">
                {(id) => (
                  <NativeSelect.Root size="xs" flex="1" disabled={v.illuminant === 'asShot'}>
                    <NativeSelect.Field
                      id={id}
                      value={v.illuminant === 'asShot' ? 'cat16' : v.adaptation}
                      onChange={(ev) => e.set({ adaptation: ev.target.value as Adaptation })}
                      title="Chromatic adaptation transform (as shot always uses CAT16)"
                    >
                      {ADAPTATIONS.map((a) => (
                        <option key={a} value={a}>
                          {ADAPTATION_LABELS[a]}
                        </option>
                      ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                )}
              </SelectRow>
              <ParamSlider
                label="Gamut compression"
                min={0}
                max={5}
                hardMax={12}
                step={0.01}
                format={fmt.fixed2}
                {...e.bind('gamut')}
              />
              <Switch.Root
                size="xs"
                colorPalette="orange"
                checked={v.clip}
                onCheckedChange={(d) => e.set({ clip: d.checked })}
              >
                <Switch.HiddenInput />
                <Switch.Control />
                <Switch.Label textStyle="2xs" color="fg.muted">
                  Clip negative RGB from gamut
                </Switch.Label>
              </Switch.Root>
            </>
          )}
        </>
      )}
      {page === 'mixer' && (
        <MixerControls t={calibrationMixer(e)} view={e.view.mixer} setView={(mixer) => e.setView({ mixer })} />
      )}
      {page === 'output' &&
        OUTPUT_GROUPS.map((g, r) => (
          <Fragment key={g.key}>
            <HStack justify="space-between" pt={r ? '1' : '0'}>
              <Text textStyle="2xs" fontWeight="medium" color="fg.muted">
                {g.title}
              </Text>
              {normalizeSwitch(e, g.key, g.hint)}
            </HStack>
            {CHANNELS.map((c, i) => (
              <ParamSlider
                key={`output-${g.key}-${i}`}
                label={c}
                min={g.min}
                max={g.max}
                hardMin={g.hardMin}
                hardMax={g.hardMax}
                step={0.01}
                track={CHANNEL_TRACKS[i]}
                format={fmt.fixed2}
                {...bindChannel(e, g.key, i)}
              />
            ))}
          </Fragment>
        ))}
    </>
  );
}
