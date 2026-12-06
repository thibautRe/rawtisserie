/** Colour primaries: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Box, Button, HStack } from '@chakra-ui/react';
import { PRIMARIES, type Primary, type PrimaryName, defaultModuleParams } from '@rawtisserie/pipeline';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { shiftDegrees } from '../mixer.ts';
import { HUE_SHIFT_180, PRIMARY_BRIGHTNESS, PRIMARY_HUES, PRIMARY_SATURATION, PRIMARY_SWATCHES } from '../curves.ts';
import { type ControlsProps, type Editor, usePanel } from '../panel.ts';

export function ColorPrimariesControls({ e }: ControlsProps<'colorPrimaries'>) {
  const { latest } = usePanel();
  /** Props for a slider bound to one field of a colour primary. */
  function bindPrimary(e: Editor<'colorPrimaries'>, name: PrimaryName, key: keyof Primary) {
    const with_ = (v: number) => e.edit({ [name]: { ...e.current()[name], [key]: v } });
    return {
      value: e.values[name][key],
      defaultValue: defaultModuleParams.colorPrimaries[name][key],
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  return (
    <>
      <HStack gap="1" justify="space-between" role="radiogroup" aria-label="Primary">
        {PRIMARIES.map((name) => {
          const p = e.values[name];
          const edited = p.hue !== 0 || p.saturation !== 0 || p.brightness !== 0;
          return (
            <Box
              key={name}
              as="button"
              role="radio"
              aria-checked={e.view.primary === name}
              aria-label={name}
              title={name}
              flex="1"
              h="5"
              borderRadius="sm"
              bg={PRIMARY_SWATCHES[name]}
              cursor="pointer"
              position="relative"
              outline={e.view.primary === name ? '2px solid' : 'none'}
              outlineColor="fg"
              outlineOffset="1px"
              onClick={() => e.setView({ primary: name })}
            >
              {edited && (
                <Box
                  position="absolute"
                  top="1"
                  right="1"
                  boxSize="1.5"
                  borderRadius="full"
                  bg="white"
                  boxShadow="xs"
                />
              )}
            </Box>
          );
        })}
      </HStack>
      <ParamSlider
        key={`${e.view.primary}-hue`}
        label="Hue"
        min={-180}
        max={180}
        step={0.1}
        curve={HUE_SHIFT_180}
        track={tracks.hueShift(PRIMARY_HUES[e.view.primary], 180, HUE_SHIFT_180)}
        format={shiftDegrees}
        {...bindPrimary(e, e.view.primary, 'hue')}
      />
      <ParamSlider
        key={`${e.view.primary}-saturation`}
        label="Saturation"
        min={-100}
        max={100}
        step={0.1}
        curve={PRIMARY_SATURATION}
        track={tracks.saturation(PRIMARY_HUES[e.view.primary])}
        format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} %`}
        {...bindPrimary(e, e.view.primary, 'saturation')}
      />
      <ParamSlider
        key={`${e.view.primary}-brightness`}
        label="Brightness"
        min={-0.25}
        max={0.25}
        hardMin={-1}
        hardMax={1}
        step={0.001}
        scale={100}
        curve={PRIMARY_BRIGHTNESS}
        track={tracks.brightness(PRIMARY_HUES[e.view.primary])}
        format={(v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)} %`}
        {...bindPrimary(e, e.view.primary, 'brightness')}
      />
      <Button
        size="2xs"
        variant="ghost"
        alignSelf="start"
        px="0"
        onClick={() => e.setView({ primariesAdvanced: !e.view.primariesAdvanced })}
      >
        {e.view.primariesAdvanced ? <ChevronDown /> : <ChevronRight />} Gamut and smoothing
      </Button>
      {e.view.primariesAdvanced && (
        <>
          <ParamSlider label="White level" min={-2} max={16} step={0.05} format={fmt.ev} {...e.bind('whiteLevel')} />
          <ParamSlider
            label="Gamut coverage"
            min={0}
            max={100}
            step={0.5}
            format={(v) => `${v.toFixed(1)} %`}
            {...e.bind('gamutCoverage')}
          />
          <ParamSlider
            label="Neutral protection"
            min={0}
            max={2}
            step={0.01}
            format={fmt.fixed2}
            {...e.bind('neutralProtection')}
          />
          <ParamSlider
            label="Brightness smoothing"
            min={1}
            max={100}
            step={0.5}
            format={(v) => `${v.toFixed(1)} %`}
            {...e.bind('brightnessSmoothing')}
          />
          <ParamSlider
            label="Saturation smoothing"
            min={0.01}
            max={2}
            step={0.01}
            format={fmt.fixed2}
            {...e.bind('saturationSmoothing')}
          />
          <ParamSlider
            label="Hue smoothing"
            min={0.01}
            max={6.28}
            step={0.01}
            scale={180 / Math.PI}
            format={(v) => `${((v * 180) / Math.PI).toFixed(0)}°`}
            {...e.bind('hueSmoothing')}
          />
        </>
      )}
    </>
  );
}
