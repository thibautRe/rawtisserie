/** Glow: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { HStack, Text } from '@chakra-ui/react';
import { CompactTab, CompactTabs } from '../../../components/CompactTabs.tsx';
import { GLOW_SHAPES } from '@rawtisserie/pipeline';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { degrees } from '../mixer.ts';
import { GLOW_RADIUS_CURVE, GLOW_SHAPE_LABELS, GLOW_SHAPE_TITLES } from '../curves.ts';
import { type ControlsProps } from '../panel.ts';
import { percent } from '../curves.ts';

export function GlowControls({ e }: ControlsProps<'glow'>) {
  return (
    <>
      <HStack gap="2" alignItems="baseline">
        <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
          Shape
        </Text>
        <CompactTabs label="Glow shape" value={e.values.shape} onChange={(shape) => e.set({ shape })}>
          {GLOW_SHAPES.map((s) => (
            <CompactTab key={s} value={s} title={GLOW_SHAPE_TITLES[s]}>
              {GLOW_SHAPE_LABELS[s]}
            </CompactTab>
          ))}
        </CompactTabs>
      </HStack>
      <ParamSlider
        label="Threshold"
        min={-4}
        max={5}
        hardMin={-8}
        hardMax={8}
        step={0.05}
        format={fmt.ev}
        track={tracks.grey}
        {...e.bind('threshold')}
      />
      <ParamSlider label="Threshold softness" {...percent} max={1} {...e.bind('softness')} />
      <ParamSlider
        label="Radius"
        min={0}
        max={500}
        hardMax={2000}
        step={1}
        curve={GLOW_RADIUS_CURVE}
        format={(v) => `${v.toFixed(0)} px`}
        {...e.bind('radius')}
      />
      <ParamSlider
        label="Falloff"
        min={-1}
        max={1}
        step={0.01}
        format={(v) =>
          v < -0.005 ? `tight ${Math.round(-v * 100)} %` : v > 0.005 ? `long ${Math.round(v * 100)} %` : 'even'
        }
        {...e.bind('falloff')}
      />
      {e.values.shape !== 'round' && (
        <>
          <ParamSlider
            key={`angle-${e.values.shape}`}
            label="Angle"
            min={e.values.shape === 'streak' ? -90 : -180}
            max={e.values.shape === 'streak' ? 90 : 180}
            hardMin={-180}
            hardMax={180}
            step={0.1}
            format={degrees}
            {...e.bind('angle')}
          />
          <ParamSlider
            label="Thickness"
            {...percent}
            max={0.5}
            hardMax={1}
            step={0.005}
            format={(v) => `${(v * 100).toFixed(1)} %`}
            {...e.bind('thickness')}
          />
        </>
      )}
      <ParamSlider
        label="Strength"
        min={0}
        max={5}
        hardMax={20}
        step={0.05}
        format={fmt.fixed2}
        {...e.bind('strength')}
      />
      <ParamSlider
        label="Tint hue"
        min={-180}
        max={180}
        step={0.1}
        track={tracks.hue(0)}
        format={degrees}
        {...e.bind('hue')}
      />
      <ParamSlider
        label="Tint saturation"
        {...percent}
        max={1}
        track={tracks.saturation(e.values.hue)}
        {...e.bind('saturation')}
      />
    </>
  );
}
