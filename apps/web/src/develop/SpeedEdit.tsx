/**
 * Speed edit's views (roadmap 2.6, `speedEdit.ts`): the bar under the image while a key
 * drives a slider, and the keys' editor (Settings › Keyboard).
 */
import { Box, Button, HStack, IconButton, NativeSelect, Stack, type StackProps, Switch, Text } from '@chakra-ui/react';
import { Check, Plus, Trash2, Undo2, X } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { ModeBar } from './ModeBar.tsx';
import { ParamSlider } from './ParamSlider.tsx';
import {
  DEFAULT_SPEED_SETTINGS,
  KEY_LAYOUTS,
  KEY_LAYOUT_LABELS,
  type KeyLayout,
  SPEED_TARGETS,
  SPEED_TARGET_IDS,
  type SpeedBinding,
  type SpeedTargetId,
  bindingConflict,
  changedDefault,
  keyLabel,
  setSpeedEditSettings,
  speedEditOn,
  speedEditSettings,
  subscribeSpeedEdit,
  targetTitle,
} from './speedEdit.ts';
import { useKeyLayout } from './speedKeys.ts';
import type { SpeedState } from './useSpeedEdit.ts';

/**
 * The bar while a key drives a slider: the slider, named plainly (what is it changing?),
 * with its key, and the ways out.
 */
export function SpeedEditBar({
  state,
  value,
  onSet,
  onCommit,
  onCancel,
  ...props
}: {
  state: SpeedState;
  value: number;
  onSet: (v: number) => void;
  onCommit: () => void;
  onCancel: () => void;
} & Omit<StackProps, 'onChange'>) {
  const { gesture, binding, held } = state;
  const target = gesture.target;
  return (
    <ModeBar {...props} data-mode-bar="speed" hint={null}>
      <Box flex="1" minW="0" px="1">
        <ParamSlider
          // A new gesture is another slider (its handlers are compared by nothing).
          key={`${gesture.id}.${binding.target}`}
          label={gesture.title === target.name ? target.name : `${gesture.title} › ${target.name}`}
          value={value}
          defaultValue={gesture.defaultValue}
          {...target.slider}
          prominent
          onChange={onSet}
          onCommit={(v) => {
            onSet(v);
            onCommit();
          }}
        />
      </Box>
      {/* Held, its release applies it: buttons only for a tap's gesture, which waits. */}
      {!held && (
        <>
          <IconButton size="xs" variant="ghost" aria-label="Cancel (Esc)" title="Cancel (Esc)" onClick={onCancel}>
            <X />
          </IconButton>
          <IconButton
            size="xs"
            colorPalette="orange"
            aria-label="Apply (Enter)"
            title="Apply (Enter, a click, or the key again)"
            onClick={onCommit}
          >
            <Check />
          </IconButton>
        </>
      )}
    </ModeBar>
  );
}

/** A key, as the layout labels it; empty while one is awaited. */
function KeyButton({
  code,
  layout,
  recording,
  onRecord,
  onKey,
  onCancel,
}: {
  code: string | null;
  layout: KeyLayout;
  recording: boolean;
  onRecord: () => void;
  onKey: (code: string) => void;
  onCancel: () => void;
}) {
  return (
    <Button
      size="xs"
      variant={recording ? 'solid' : 'outline'}
      colorPalette={recording ? 'orange' : undefined}
      w="10"
      flexShrink={0}
      fontFamily={recording ? undefined : 'mono'}
      aria-label={recording ? 'Press a key' : `Key ${code && keyLabel(code, layout)}: change`}
      title={recording ? 'Press a key (Esc to keep it)' : 'Change the key'}
      autoFocus={recording}
      onClick={onRecord}
      onBlur={() => recording && onCancel()}
      onKeyDown={(e) => {
        if (!recording) return;
        // Neither the dialog (Esc) nor the developer behind it.
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') onCancel();
        else if (!['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) onKey(e.code);
      }}
    >
      {recording ? '…' : code && keyLabel(code, layout)}
    </Button>
  );
}

function TargetSelect({ value, onChange }: { value: SpeedTargetId; onChange: (t: SpeedTargetId) => void }) {
  return (
    <NativeSelect.Root size="xs" flex="1">
      <NativeSelect.Field
        aria-label="What the key drives"
        value={value}
        onChange={(e) => onChange(e.target.value as SpeedTargetId)}
      >
        {SPEED_TARGET_IDS.map((id) => (
          <option key={id} value={id}>
            {targetTitle(id)}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

/** The keys and what each drives, the layout their labels follow; kept on this device. */
export function SpeedEditKeys() {
  const settings = useSyncExternalStore(subscribeSpeedEdit, speedEditSettings);
  const { layout, detectable } = useKeyLayout();
  const { bindings } = settings;
  // The row whose key is awaited: an index, or `bindings.length` for a new one.
  const [recording, setRecording] = useState<number | null>(null);
  const [error, setError] = useState<{ at: number; text: string } | null>(null);
  const [adding, setAdding] = useState<SpeedTargetId>('exposure');

  const atDefaults = JSON.stringify(bindings) === JSON.stringify(DEFAULT_SPEED_SETTINGS.bindings);
  const save = (next: readonly SpeedBinding[]) => setSpeedEditSettings({ ...settings, bindings: next });
  const record = (at: number) => {
    setError(null);
    setRecording(at);
  };
  const keyFor = (at: number, code: string) => {
    const existing = at < bindings.length ? at : null;
    const conflict = bindingConflict(code, bindings, layout, existing);
    if (conflict) return setError({ at, text: conflict });
    setError(null);
    setRecording(null);
    save(existing === null ? [...bindings, { code, target: adding }] : bindings.with(at, { ...bindings[at]!, code }));
  };
  /** Row `at` back to the default it was, unless its key went to another row meanwhile. */
  const revert = (at: number, to: SpeedBinding) => {
    const conflict = to.code === bindings[at]!.code ? null : bindingConflict(to.code, bindings, layout, at);
    if (conflict) return setError({ at, text: conflict });
    setError(null);
    save(bindings.with(at, to));
  };
  // "Detected" only where the browser can tell the layout; elsewhere keys are named as on QWERTY.
  const layouts = KEY_LAYOUTS.filter((l) => l !== 'auto' || detectable !== false);
  const shownLayout = layout === 'auto' && detectable === false ? 'qwerty' : layout;

  const row = (at: number, code: string | null, target: SpeedTargetId, onTarget: (t: SpeedTargetId) => void) => {
    const was = at < bindings.length ? changedDefault(bindings[at]!) : null;
    return (
      <Stack key={at} gap="1">
        <HStack gap="2">
          <KeyButton
            code={code}
            layout={layout}
            recording={recording === at}
            onRecord={() => record(at)}
            onKey={(c) => keyFor(at, c)}
            onCancel={() => {
              setRecording(null);
              setError(null);
            }}
          />
          <TargetSelect value={target} onChange={onTarget} />
          {/* Its place kept on every row (hidden), so that the rows line up and don't move. */}
          <IconButton
            size="xs"
            variant="ghost"
            visibility={was ? 'visible' : 'hidden'}
            disabled={!was}
            aria-hidden={!was || undefined}
            aria-label={
              was ? `Revert to ${keyLabel(was.code, layout)}: ${SPEED_TARGETS[was.target].name}` : 'Unchanged'
            }
            title={was ? `Changed: revert to ${keyLabel(was.code, layout)}, ${targetTitle(was.target)}` : undefined}
            onClick={() => was && revert(at, was)}
          >
            <Undo2 />
          </IconButton>
          {at < bindings.length ? (
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={`Remove ${code && keyLabel(code, layout)}`}
              onClick={() => save(bindings.toSpliced(at, 1))}
            >
              <Trash2 />
            </IconButton>
          ) : (
            <IconButton size="xs" variant="ghost" aria-label="Don’t add" onClick={() => setRecording(null)}>
              <X />
            </IconButton>
          )}
        </HStack>
        {error?.at === at && (
          <Text textStyle="xs" color="fg.error">
            {error.text}
          </Text>
        )}
      </Stack>
    );
  };

  const on = speedEditOn(settings);
  return (
    <Stack gap="4">
      <Text textStyle="sm" color="fg.muted">
        In the developer, hold a key and move the mouse (or scroll) to drive its slider; release the key to apply.
      </Text>
      <Switch.Root
        size="sm"
        colorPalette="orange"
        checked={on}
        onCheckedChange={(e) => setSpeedEditSettings({ ...settings, on: e.checked })}
      >
        <Switch.HiddenInput />
        <Switch.Control />
        <Switch.Label>Speed edit</Switch.Label>
      </Switch.Root>
      {on && (
        <>
          <HStack gap="2">
            <Text textStyle="sm" flexShrink={0}>
              Keyboard layout
            </Text>
            <NativeSelect.Root size="xs" maxW="56">
              <NativeSelect.Field
                aria-label="Keyboard layout"
                value={shownLayout}
                onChange={(e) => setSpeedEditSettings({ ...settings, layout: e.target.value as KeyLayout })}
              >
                {layouts.map((l) => (
                  <option key={l} value={l}>
                    {KEY_LAYOUT_LABELS[l]}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </HStack>
          <Stack gap="2" data-speed-keys>
            {bindings.map((b, i) => row(i, b.code, b.target, (target) => save(bindings.with(i, { ...b, target }))))}
            {recording === bindings.length && row(bindings.length, null, adding, setAdding)}
            {!bindings.length && recording === null && (
              <Text textStyle="sm" color="fg.muted">
                No keys
              </Text>
            )}
          </Stack>
          <HStack gap="2">
            <Button size="xs" variant="outline" disabled={recording !== null} onClick={() => record(bindings.length)}>
              <Plus /> Add a key
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={atDefaults}
              onClick={() => {
                setRecording(null);
                setError(null);
                setSpeedEditSettings({ ...settings, bindings: DEFAULT_SPEED_SETTINGS.bindings });
              }}
            >
              Reset to defaults
            </Button>
          </HStack>
        </>
      )}
    </Stack>
  );
}
