/** Film grain: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { HStack, Stack, Text } from '@chakra-ui/react';
import { GRAIN_MODES, GRAIN_RELATIVE_TO } from '@rawtisserie/pipeline';
import { CompactTab, CompactTabs } from '../../../components/CompactTabs.tsx';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import {
  GRAIN_MODE_LABELS,
  GRAIN_MODE_TITLES,
  GRAIN_RELATIVE_LABELS,
  GRAIN_RELATIVE_TITLES,
  percent,
} from '../curves.ts';
import { type ControlsProps } from '../panel.ts';

export function GrainControls({ e }: ControlsProps<'grain'>) {
  return (
    <>
      <HStack gap="2" alignItems="baseline">
        <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
          Film
        </Text>
        <CompactTabs label="Grain mode" value={e.values.mode} onChange={(mode) => e.set({ mode })}>
          {GRAIN_MODES.map((m) => (
            <CompactTab key={m} value={m} title={GRAIN_MODE_TITLES[m]}>
              {GRAIN_MODE_LABELS[m]}
            </CompactTab>
          ))}
        </CompactTabs>
      </HStack>
      <ParamSlider label="Filling" {...percent} max={0.95} {...e.bind('filling')} />
      {/* What the size is relative to, kept with it: closer to it than to the next slider. */}
      <Stack gap="0" pb="3">
        <ParamSlider
          label="Crystal size"
          min={1}
          max={16}
          hardMax={31}
          step={0.1}
          format={(v) => `${v.toFixed(1)} px`}
          {...e.bind('size')}
        />
        <HStack gap="2" alignItems="baseline">
          <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
            Size relative to
          </Text>
          <CompactTabs
            label="Grain size relative to"
            value={e.values.relativeTo}
            onChange={(relativeTo) => e.set({ relativeTo })}
          >
            {GRAIN_RELATIVE_TO.map((r) => (
              <CompactTab key={r} value={r} title={GRAIN_RELATIVE_TITLES[r]}>
                {GRAIN_RELATIVE_LABELS[r]}
              </CompactTab>
            ))}
          </CompactTabs>
        </HStack>
      </Stack>
      <ParamSlider
        label="Size variation"
        min={0}
        max={2}
        step={0.01}
        format={fmt.fixed2}
        {...e.bind('sizeVariation')}
      />
      <ParamSlider label="Layers" min={1} max={64} step={1} format={(v) => v.toFixed(0)} {...e.bind('layers')} />
      <ParamSlider label="Capture" min={-1} max={1} step={0.05} format={fmt.ev} {...e.bind('capture')} />
      {e.values.mode === 'color' && (
        <>
          <ParamSlider label="Layer correlation" {...percent} max={1} {...e.bind('correlation')} />
          <ParamSlider label="Colorfulness" {...percent} max={1} {...e.bind('colorfulness')} />
        </>
      )}
    </>
  );
}
