/** The channel mixer's controls, shared by colour calibration and colour balance. */
import { Box, Button, HStack, Switch, Text } from '@chakra-ui/react';
import { CompactTab, CompactTabs } from '../../components/CompactTabs.tsx';
import {
  type MixerRows,
  mixerMatrix,
  mixerRows,
  primariesFromMatrix,
  whitePreservingFromMatrix,
  withoutWhiteShift,
} from '@rawtisserie/pipeline';
import { Fragment } from 'react';
import { ParamSlider, fmt } from '../ParamSlider.tsx';
import { CHANNELS, MIXER_VIEW_LABELS, MIXER_VIEWS, type MixerView } from '../panelCatalog.ts';
import { tracks } from '../slider.ts';
import { CHANNEL_TRACKS, MIXER_VIEW_TITLES, NORMALIZE_KEYS } from './calibration.ts';
import {
  MIXER_ANGLES,
  MIXER_MODES,
  PRIMARY_CSS_HUES,
  ZERO_MAGNITUDE,
  degrees,
  shiftDegrees,
  type MixerKey,
  type MixerMode,
  type MixerTarget,
  type Vec3,
} from './mixer.ts';
import { HUE_SHIFT_90 } from './curves.ts';
import { usePanel } from './panel.ts';

/**
 * The channel mixer's controls (Ansel's mixer modes) for a mixer: colour calibration's,
 * or one of colour balance's ranges.
 */
export function MixerControls({
  t,
  view,
  setView,
}: {
  t: MixerTarget;
  view: MixerView;
  setView: (view: MixerView) => void;
}) {
  const { latest, angles, setAngle } = usePanel();
  /**
   * Props for a slider of a mixer primaries mode. The recipe keeps the matrix: the value
   * is read from it, and a change rebuilds it (a degenerate mix is ignored, as in Ansel).
   */
  function bindMixer(t: MixerTarget, mode: MixerMode, key: MixerKey) {
    const { read, write, identity } = MIXER_MODES[mode];
    const with_ = (v: number) => {
      const { white, rows } = t.current();
      const next = mixerValues(t.id, mode, white, rows);
      if (!next) return latest.current.params;
      const was = next[key];
      next[key] = v;
      // Remember the angles, so that one survives its magnitude going through zero.
      for (const [angle] of MIXER_ANGLES[mode]) setAngle(t.id, `${mode}.${angle}`, next[angle]);
      const readable = () => {
        const m = write(white, next as never);
        return m && read(white, m) ? m : null;
      };
      // A mix this mode can't read back (e.g. a primary on the white, at purity 0, the
      // white on the primaries' edge, at purity 1, or a hue that makes it singular) would
      // replace the sliders with a message mid-drag. A value right on such a point (typed)
      // takes the nearest one that works, back towards where it was; otherwise the slider
      // stops at the last mix it can show.
      let m = readable();
      if (!m && v !== was) {
        next[key] = v - Math.sign(v - was) * 1e-4;
        m = readable();
      }
      return m ? t.edit(mixerRows(m)) : latest.current.params;
    };
    const defaultValue = (identity as Record<MixerKey, number>)[key];
    return {
      value: mixerValues(t.id, mode, t.white, t.values)?.[key] ?? defaultValue,
      defaultValue,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Props for a slider bound to one coefficient of a mixer's row. */
  function bindRow(t: MixerTarget, row: 'red' | 'green' | 'blue', i: number) {
    const with_ = (v: number) => t.edit({ [row]: t.current().rows[row].map((c, j) => (j === i ? v : c)) });
    return {
      value: t.values[row][i]!,
      defaultValue: i === ['red', 'green', 'blue'].indexOf(row) ? 1 : 0,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Props for the log mixing slider. */
  function bindLogMix(t: MixerTarget) {
    return {
      value: t.values.logMix,
      defaultValue: 0,
      onChange: (v: number) => latest.current.onChange(t.edit({ logMix: v })),
      onCommit: (v: number) => latest.current.onCommit(t.edit({ logMix: v })),
    };
  }

  /** Props for the mixer's strength slider (colour calibration's). */
  function bindStrength(t: MixerTarget) {
    return {
      value: t.values.mixerStrength ?? 1,
      defaultValue: 1,
      onChange: (v: number) => latest.current.onChange(t.edit({ mixerStrength: v })),
      onCommit: (v: number) => latest.current.onCommit(t.edit({ mixerStrength: v })),
    };
  }

  /** A "normalize" switch for a mixer's row. */
  const rowSwitch = (t: MixerTarget, row: 'red' | 'green' | 'blue', hint: string) => {
    const key = NORMALIZE_KEYS[row];
    return (
      <Switch.Root
        size="xs"
        colorPalette="orange"
        checked={t.values[key]}
        onCheckedChange={(d) => t.set({ [key]: d.checked })}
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

  /** A mixer mode's values, with the remembered angles (of mixer `id`) where they are undefined. */
  function mixerValues(id: string, mode: MixerMode, white: Vec3, rows: MixerRows) {
    const values = MIXER_MODES[mode].read(white, mixerMatrix(rows)) as Record<MixerKey, number> | null;
    if (!values) return null;
    for (const [angle, magnitude, zero] of MIXER_ANGLES[mode]) {
      if (Math.abs(values[magnitude] - zero) < ZERO_MAGNITUDE)
        values[angle] = angles.current[id]?.[`${mode}.${angle}`] ?? 0;
    }
    return values;
  }

  const { white } = t;
  const matrix = mixerMatrix(t.values);
  return (
    <>
      {t.values.mixerStrength !== undefined && (
        <ParamSlider
          key={`${t.keyPrefix}mixerStrength`}
          label="Strength"
          min={0}
          max={2}
          origin={1}
          step={0.01}
          scale={100}
          format={(s) => `${(s * 100).toFixed(0)} %`}
          {...bindStrength(t)}
        />
      )}
      {
        <HStack gap="2" alignItems="baseline">
          <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
            Edit as
          </Text>
          <CompactTabs label="Mixer view" value={view} onChange={setView}>
            {MIXER_VIEWS.map((m) => (
              <CompactTab key={m} value={m} title={MIXER_VIEW_TITLES[m]}>
                {MIXER_VIEW_LABELS[m]}
              </CompactTab>
            ))}
          </CompactTabs>
        </HStack>
      }
      {view === 'primaries' && !primariesFromMatrix(white, matrix) && (
        <Text textStyle="2xs" color="fg.subtle">
          This mix is singular, so it can’t be shown as primaries. Edit it as channels, or reset the module.
        </Text>
      )}
      {view === 'primaries' && primariesFromMatrix(white, matrix) && (
        <>
          <ParamSlider
            key={`${t.keyPrefix}primaries-whiteHue`}
            label="White hue"
            min={-180}
            max={180}
            step={0.1}
            track={tracks.hue(0)}
            format={degrees}
            {...bindMixer(t, 'primaries', 'whiteHue')}
          />
          <ParamSlider
            key={`${t.keyPrefix}primaries-whitePurity`}
            label="White purity"
            min={0}
            max={t.whitePurity?.max ?? 0.1}
            hardMax={t.whitePurity?.hardMax ?? 2}
            step={0.0005}
            format={(p) => p.toFixed(4)}
            {...bindMixer(t, 'primaries', 'whitePurity')}
          />
          {CHANNELS.map((c, i) => {
            const name = c.toLowerCase() as 'red' | 'green' | 'blue';
            return (
              <Fragment key={name}>
                <ParamSlider
                  key={`${t.keyPrefix}primaries-${name}Hue`}
                  label={`${c} hue`}
                  min={-90}
                  max={90}
                  hardMin={-180}
                  hardMax={180}
                  step={0.1}
                  curve={HUE_SHIFT_90}
                  track={tracks.hueShift(PRIMARY_CSS_HUES[i]!, 90, HUE_SHIFT_90)}
                  format={shiftDegrees}
                  {...bindMixer(t, 'primaries', `${name}Hue`)}
                />
                <ParamSlider
                  key={`${t.keyPrefix}primaries-${name}Purity`}
                  label={`${c} purity`}
                  min={0}
                  max={2}
                  origin={1}
                  step={0.01}
                  track={tracks.saturation(PRIMARY_CSS_HUES[i]!)}
                  format={fmt.fixed2}
                  {...bindMixer(t, 'primaries', `${name}Purity`)}
                />
              </Fragment>
            );
          })}
          <ParamSlider
            key={`${t.keyPrefix}primaries-gain`}
            label="Gain"
            min={0}
            max={2}
            origin={1}
            hardMin={-8}
            hardMax={8}
            step={0.01}
            track={tracks.grey}
            format={fmt.fixed2}
            {...bindMixer(t, 'primaries', 'gain')}
          />
        </>
      )}
      {view === 'whitePreserving' &&
        !whitePreservingFromMatrix(white, matrix) &&
        (() => {
          const clamped = withoutWhiteShift(white, matrix);
          return (
            <>
              <Text textStyle="2xs" color="fg.subtle">
                This mix also shifts the white (a tint or a brightness change), which white-preserving primaries can’t
                show.
                {clamped && ' Removing the shift keeps each primary’s hue and saturation.'}
              </Text>
              {clamped && (
                <Button size="2xs" variant="outline" alignSelf="start" onClick={() => t.set(mixerRows(clamped))}>
                  Remove the white shift
                </Button>
              )}
            </>
          );
        })()}
      {view === 'whitePreserving' && whitePreservingFromMatrix(white, matrix) && (
        <>
          {CHANNELS.map((c, i) => {
            const name = c.toLowerCase() as 'red' | 'green' | 'blue';
            return (
              <Fragment key={name}>
                <ParamSlider
                  key={`${t.keyPrefix}whitePreserving-${name}Rotation`}
                  label={`${c} rotation`}
                  min={-90}
                  max={90}
                  hardMin={-180}
                  hardMax={180}
                  step={0.1}
                  curve={HUE_SHIFT_90}
                  track={tracks.hueShift(PRIMARY_CSS_HUES[i]!, 90, HUE_SHIFT_90)}
                  format={shiftDegrees}
                  {...bindMixer(t, 'whitePreserving', `${name}Rotation`)}
                />
                <ParamSlider
                  key={`${t.keyPrefix}whitePreserving-${name}Saturation`}
                  label={`${c} saturation`}
                  min={-1}
                  max={1}
                  hardMax={2}
                  step={0.01}
                  track={tracks.saturation(PRIMARY_CSS_HUES[i]!)}
                  {...bindMixer(t, 'whitePreserving', `${name}Saturation`)}
                />
              </Fragment>
            );
          })}
        </>
      )}
      {view === 'channels' &&
        (['red', 'green', 'blue'] as const).map((row, r) => (
          <Fragment key={row}>
            <HStack justify="space-between" pt={r ? '1' : '0'}>
              <Text textStyle="2xs" fontWeight="medium" color="fg.muted">
                {CHANNELS[r]} output
              </Text>
              {rowSwitch(t, row, 'Scale the coefficients so that they add up to 1 (greys stay grey)')}
            </HStack>
            {CHANNELS.map((c, i) => (
              <ParamSlider
                key={`${t.keyPrefix}channels-${row}-${i}`}
                label={`Input ${c.toLowerCase()}`}
                min={-2}
                max={2}
                step={0.01}
                track={CHANNEL_TRACKS[i]}
                format={fmt.fixed2}
                {...bindRow(t, row, i)}
              />
            ))}
          </Fragment>
        ))}
      {/* Advanced: last, under the mix it reads. */}
      <Box pt="2">
        <ParamSlider
          key={`${t.keyPrefix}logMix`}
          label="Log mixing"
          info="Mixes the channels in proportion to their own level rather than by adding light: saturated colours keep their purity and dark channels stay dark, while mid-saturated colours shift as the mix asks. Greys and brightness are the same either way."
          min={0}
          max={1}
          step={0.01}
          scale={100}
          format={(s) => `${(s * 100).toFixed(0)} %`}
          {...bindLogMix(t)}
        />
      </Box>
    </>
  );
}
