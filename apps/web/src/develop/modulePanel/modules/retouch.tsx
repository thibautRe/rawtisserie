/** Retouch: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Button, HStack, IconButton, NativeSelect, Stack, Text } from '@chakra-ui/react';
import { SPOT_MODES, type SpotMode, defaultSpot, removeSpot, updateShape, updateSpot } from '@rawtisserie/pipeline';
import { Trash2 } from 'lucide-react';
import { MODULE_TITLES, instanceTitle } from '../../changes.ts';
import { ParamSlider } from '../../ParamSlider.tsx';
import { type ShapeUi, hexToRec2020, isEditing, rec2020ToHex } from '../../retouch.ts';
import { BrushSettings, ShapeSettingsSliders, ShapeToolBar } from '../../ShapeTools.tsx';
import { type ShapeSettings, withShapeSettings } from '../../shapeSettings.ts';
import { SelectRow, scrollIntoList } from '../chrome.tsx';
import { SHAPE_LABELS, SPOT_MODE_LABELS } from '../curves.ts';
import { type ControlsProps, type ModulePanelProps, usePanel, type SpotShapes } from '../panel.ts';

export function RetouchControls({
  e,
  shapeUi,
  spotShapes,
}: ControlsProps<'retouch', Pick<ModulePanelProps, 'shapeUi'> & { spotShapes: SpotShapes }>) {
  const { latest, commit } = usePanel();
  const ui = shapeUi;
  const setUi = (patch: Partial<ShapeUi>) => latest.current.onShapeUi(patch);
  // The overlay edits one instance at a time.
  const editing = isEditing(ui, 'retouch', e.id);
  const spots = e.values.spots;
  const sel = editing && ui.selected !== null && ui.selected < spots.length ? ui.selected : null;
  const spot = sel === null ? null : spots[sel]!;
  const name = () => {
    const m = latest.current.params.modules.find((x) => x.id === e.id);
    return m ? instanceTitle(latest.current.params, m) : MODULE_TITLES.retouch;
  };
  /** Props for a slider bound to a field of the selected spot. */
  const bindSpot = (index: number, key: 'opacity' | 'radius') => {
    const with_ = (v: number) => updateSpot(latest.current.params, e.id, index, { [key]: v });
    return {
      value: spots[index]![key],
      defaultValue: defaultSpot[key],
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  };
  /** The recipe with the settings of shape `id` (the selected spot's) patched. */
  const withSettings = (id: string, patch: Partial<ShapeSettings>) => {
    const current = latest.current.params.shapes?.[id];
    return current ? updateShape(latest.current.params, id, withShapeSettings(current, patch)) : latest.current.params;
  };
  // The selected spot's shape's settings (`spotShapes` has the edited instance's).
  const settings = spot ? spotShapes.selected : null;
  return (
    <>
      <ShapeToolBar ui={ui} target="retouch" id={e.id} kind="retouch" noun="spots" onUi={setUi} />
      <SelectRow label="New spots">
        {(id) => (
          <NativeSelect.Root size="xs" flex="1">
            <NativeSelect.Field id={id} value={ui.mode} onChange={(ev) => setUi({ mode: ev.target.value as SpotMode })}>
              {SPOT_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {SPOT_MODE_LABELS[mode]}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        )}
      </SelectRow>
      {ui.tool === 'brush' && editing && <BrushSettings ui={ui} onUi={setUi} />}
      {spots.length === 0 ? (
        <Text textStyle="2xs" color="fg.subtle">
          Pick a shape, then click or drag on the image to add a spot
        </Text>
      ) : (
        // Scrolls on its own: some images have many spots.
        <Stack
          gap="0"
          maxH="44"
          position="relative"
          overflowY="auto"
          borderWidth={spots.length > 7 ? '1px' : 0}
          borderRadius="l2"
        >
          {spots.map((s, i) => (
            <HStack key={i} gap="0" ref={i === sel ? scrollIntoList : undefined}>
              <Button
                size="2xs"
                flex="1"
                justifyContent="flex-start"
                variant={i === sel ? 'subtle' : 'ghost'}
                colorPalette={i === sel ? 'orange' : 'gray'}
                onClick={() =>
                  setUi({ editing: true, target: 'retouch', instance: e.id, kind: 'retouch', selected: i })
                }
              >
                {i + 1}. {SPOT_MODE_LABELS[s.mode]}
                <Text as="span" color="fg.subtle">
                  {spotShapes.types[s.shape] ? SHAPE_LABELS[spotShapes.types[s.shape]!] : ''}
                </Text>
              </Button>
              <IconButton
                size="2xs"
                variant="ghost"
                aria-label={`Delete spot ${i + 1}`}
                onClick={() => {
                  commit((p) => removeSpot(p, e.id, i), `${name()}: spot removed`);
                  if (sel !== null && sel >= i) setUi({ selected: sel === i ? null : sel - 1 });
                }}
              >
                <Trash2 />
              </IconButton>
            </HStack>
          ))}
        </Stack>
      )}
      {spot && sel !== null && (
        <Stack gap="1.5" key={sel}>
          <SelectRow label={`Spot ${sel + 1}`}>
            {(id) => (
              <NativeSelect.Root size="xs" flex="1">
                <NativeSelect.Field
                  id={id}
                  value={spot.mode}
                  onChange={(ev) =>
                    commit(
                      (p) => updateSpot(p, e.id, sel, { mode: ev.target.value as SpotMode }),
                      `${name()}: spot mode`,
                    )
                  }
                >
                  {SPOT_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {SPOT_MODE_LABELS[mode]}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            )}
          </SelectRow>
          <ParamSlider
            label="Opacity"
            min={0}
            max={1}
            step={0.01}
            scale={100}
            format={(v) => `${Math.round(v * 100)} %`}
            {...bindSpot(sel, 'opacity')}
          />
          {settings && (
            <ShapeSettingsSliders
              settings={settings}
              opacity={false}
              onChange={(patch) => latest.current.onChange(withSettings(spot.shape, patch))}
              onCommit={(patch, what) =>
                latest.current.onCommit(withSettings(spot.shape, patch), `${name()}: spot ${what}`)
              }
            />
          )}
          {spot.mode === 'blur' && (
            <ParamSlider
              label="Blur radius"
              min={0}
              max={100}
              step={0.5}
              format={(v) => `${v.toFixed(1)} px`}
              {...bindSpot(sel, 'radius')}
            />
          )}
          {spot.mode === 'fill' && (
            <HStack justify="space-between">
              <Text textStyle="xs">Fill color</Text>
              <input
                type="color"
                aria-label="Fill color"
                value={rec2020ToHex(spot.color)}
                onChange={(ev) =>
                  latest.current.onCommit(
                    updateSpot(latest.current.params, e.id, sel, { color: hexToRec2020(ev.target.value) }),
                  )
                }
              />
            </HStack>
          )}
        </Stack>
      )}
    </>
  );
}
