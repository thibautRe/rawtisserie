/** Raw denoise: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Button, HStack, NativeSelect, Text } from '@chakra-ui/react';
import { DENOISE_SIZES, type DenoiseSize, type DenoiseVariant, LATEST_DENOISE_VERSION } from '@rawtisserie/pipeline';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { SelectRow } from '../chrome.tsx';
import { DENOISE_SIZE_LABELS, DenoiseState, KeptDenoiseIcon, megabytes } from '../denoise.tsx';
import { type ControlsProps, type ModulePanelProps, usePanel } from '../panel.ts';
import { percent } from '../curves.ts';

export function RawDenoiseControls({
  e,
  denoise,
  iso,
}: ControlsProps<'rawDenoise', Pick<ModulePanelProps, 'denoise' | 'iso'>>) {
  const { latest } = usePanel();
  const v = e.values;
  const corrections = (['Red', 'Green', 'Blue'] as const).map((label, c) => {
    const with_ = (x: number) =>
      e.edit({ corrections: v.corrections.map((y, i) => (i === c ? x : y)) as [number, number, number] });
    return (
      <ParamSlider
        key={label}
        label={`${label} correction`}
        min={0.5}
        max={8}
        step={0.01}
        format={fmt.fixed2}
        value={v.corrections[c]!}
        defaultValue={e.defaults.corrections[c]!}
        // Read when moved: the slider keeps its first handlers.
        onChange={(x) => latest.current.onChange(with_(x))}
        onCommit={(x) => latest.current.onCommit(with_(x))}
      />
    );
  });
  return (
    <>
      {e.enabled && (
        <DenoiseState
          status={denoise}
          model={v.model}
          onUpgrade={() => e.set({ model: { ...v.model, version: LATEST_DENOISE_VERSION } })}
          onHighRes={() => latest.current.onHighRes?.()}
        />
      )}
      {(iso !== null || (e.enabled && denoise?.kept)) && (
        <HStack gap="2">
          {iso !== null && (
            <Text textStyle="xs" color="fg.muted" data-denoise-iso>
              Shot at{' '}
              <Text as="span" fontFamily="numeric" fontVariantNumeric="tabular-nums" color="fg">
                ISO {iso}
              </Text>
            </Text>
          )}
          {e.enabled && (
            <HStack ms="auto">
              <KeptDenoiseIcon kept={denoise?.kept} />
            </HStack>
          )}
        </HStack>
      )}
      <ParamSlider label="Strength" {...percent} max={1} {...e.bind('strength')} />
      <SelectRow label="Model">
        {(id) => (
          <NativeSelect.Root size="xs" flex="1">
            <NativeSelect.Field
              id={id}
              value={v.model.size}
              onChange={(ev) => e.set({ model: { ...v.model, size: ev.target.value as DenoiseSize } })}
              title="Larger models remove noise better, and take longer"
            >
              {DENOISE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {DENOISE_SIZE_LABELS[size]} ({megabytes({ ...v.model, size })})
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        )}
      </SelectRow>
      <SelectRow label="Variant">
        {(id) => (
          <NativeSelect.Root size="xs" flex="1">
            <NativeSelect.Field
              id={id}
              value={v.model.variant}
              onChange={(ev) => e.set({ model: { ...v.model, variant: ev.target.value as DenoiseVariant } })}
              title="Multiscale also looks at a downscaled image: less blotchy colour noise"
            >
              <option value="multi">Multiscale</option>
              <option value="single">Single scale</option>
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        )}
      </SelectRow>
      <Button
        size="2xs"
        variant="ghost"
        alignSelf="start"
        px="0"
        onClick={() => e.setView({ denoiseAdvanced: !e.view.denoiseAdvanced })}
      >
        {e.view.denoiseAdvanced ? <ChevronDown /> : <ChevronRight />} Noise corrections
      </Button>
      {e.view.denoiseAdvanced && (
        <>
          <ParamSlider label="Noise level" {...percent} {...e.bind('noiseLevel')} />
          {corrections}
        </>
      )}
    </>
  );
}
