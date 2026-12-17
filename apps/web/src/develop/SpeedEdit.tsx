/**
 * Speed edit's views (roadmap 2.6, `speedEdit.ts`): the bar under the image while a key
 * drives a slider, and the keys' editor (Settings › Keyboard, and a dialog from the bar).
 */
import {
  Box,
  Button,
  CloseButton,
  Dialog,
  HStack,
  IconButton,
  Kbd,
  NativeSelect,
  Portal,
  Stack,
  type StackProps,
  Text,
} from '@chakra-ui/react';
import { Check, Keyboard, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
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
  detectLayout,
  keyLabel,
  layoutDetected,
  setSpeedEditSettings,
  speedEditSettings,
  subscribeSpeedEdit,
  targetTitle,
} from './speedEdit.ts';
import type { SpeedState } from './useSpeedEdit.ts';

/** The keys' labels follow the layout the browser tells, once it has. */
function useKeyLayout(): KeyLayout {
  const { layout } = useSyncExternalStore(subscribeSpeedEdit, speedEditSettings);
  const [, setDetected] = useState(layoutDetected());
  useEffect(() => {
    if (layout === 'auto') void detectLayout().then(setDetected);
  }, [layout]);
  return layout;
}

/** The bar while a key drives a slider: what it drives, the slider itself, and the ways out. */
export function SpeedEditBar({
  state,
  value,
  onSet,
  onCommit,
  onCancel,
  onKeys,
  ...props
}: {
  state: SpeedState;
  value: number;
  onSet: (v: number) => void;
  onCommit: () => void;
  onCancel: () => void;
  onKeys: () => void;
} & Omit<StackProps, 'onChange'>) {
  const layout = useKeyLayout();
  const { gesture, binding, held } = state;
  const key = keyLabel(binding.code, layout);
  const target = gesture.target;
  return (
    <ModeBar
      {...props}
      data-mode-bar="speed"
      hint={
        <>
          <Kbd size="sm" me="1.5">
            {key}
          </Kbd>
          {held ? `Release ${key} to apply` : `Click, Enter or ${key} to apply`} · Move the mouse or scroll · Shift
          faster, Ctrl finer · Esc to cancel
        </>
      }
    >
      <Box w="56" px="1">
        <ParamSlider
          // A new gesture is another slider (its handlers are compared by nothing).
          key={`${gesture.id}.${binding.target}`}
          label={gesture.title === target.name ? target.name : `${gesture.title} › ${target.name}`}
          value={value}
          defaultValue={gesture.defaultValue}
          {...target.slider}
          onChange={onSet}
          onCommit={(v) => {
            onSet(v);
            onCommit();
          }}
        />
      </Box>
      <IconButton size="xs" variant="ghost" aria-label="Speed edit keys" title="Speed edit keys" onClick={onKeys}>
        <Keyboard />
      </IconButton>
      <Button size="xs" variant="ghost" onClick={onCancel}>
        <X /> Cancel
      </Button>
      <Button size="xs" colorPalette="orange" onClick={onCommit}>
        <Check /> Apply
      </Button>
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
      minW="20"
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
      {recording ? 'Press a key…' : code && keyLabel(code, layout)}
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
  const layout = useKeyLayout();
  const { bindings } = settings;
  // The row whose key is awaited: an index, or `bindings.length` for a new one.
  const [recording, setRecording] = useState<number | null>(null);
  const [error, setError] = useState<{ at: number; text: string } | null>(null);
  const [adding, setAdding] = useState<SpeedTargetId>('exposure');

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
  const detected = layout === 'auto' && layoutDetected();

  const row = (at: number, code: string | null, target: SpeedTargetId, onTarget: (t: SpeedTargetId) => void) => (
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

  return (
    <Stack gap="4">
      <Text textStyle="sm" color="fg.muted">
        In the developer, hold a key and move the mouse (or scroll) to drive its slider; release the key to apply. Or
        tap it, move, and click or press Enter. Shift is faster, Ctrl finer, Esc cancels. Keys stay where they are on
        the keyboard whatever its layout, which only names them.
      </Text>
      <HStack gap="2">
        <Text textStyle="sm" flexShrink={0}>
          Keyboard layout
        </Text>
        <NativeSelect.Root size="xs" maxW="56">
          <NativeSelect.Field
            aria-label="Keyboard layout"
            value={layout}
            onChange={(e) => setSpeedEditSettings({ ...settings, layout: e.target.value as KeyLayout })}
          >
            {KEY_LAYOUTS.map((l) => (
              <option key={l} value={l}>
                {l === 'auto' && !detected ? 'Detected (not by this browser: QWERTY)' : KEY_LAYOUT_LABELS[l]}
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
          onClick={() => {
            setRecording(null);
            setError(null);
            setSpeedEditSettings({ ...settings, bindings: DEFAULT_SPEED_SETTINGS.bindings });
          }}
        >
          Reset to defaults
        </Button>
      </HStack>
      <Text textStyle="xs" color="fg.subtle">
        {SPEED_TARGETS.autoTune.name} has no slider: its key runs every auto-tune at once.
      </Text>
    </Stack>
  );
}

/** The keys' editor over the developer. Mount it to open it. */
export function SpeedEditKeysDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog.Root open size="md" scrollBehavior="inside" onOpenChange={(e) => !e.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>Speed edit keys</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <SpeedEditKeys />
            </Dialog.Body>
            <Dialog.Footer>
              <Dialog.ActionTrigger asChild>
                <Button variant="outline">Done</Button>
              </Dialog.ActionTrigger>
            </Dialog.Footer>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
