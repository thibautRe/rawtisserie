import { Box, Center, IconButton, Menu, Portal, ProgressCircle, Spinner, Stack, Text } from '@chakra-ui/react';
import { CloudAlert, CloudCheck, CloudLightning } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '../lib/format.ts';
import { FAST_MODE_PREFERENCES, type FastState, setFastModePreference, useFastModePreference } from './fastMode.ts';
import type { SaveStatus } from './useAutosave.ts';

/** Only show the saving state once a save has taken this long. */
const SAVING_DELAY_MS = 1000;

export interface PhotoStatusProps {
  /** Autosave state (library mode only). */
  save?: { status: SaveStatus; retry: () => void };
  /** Fast mode (roadmap 10.4), for a photo that has a fast copy. */
  fast?: FastState | null;
  /** Zoomed in past the detail the fast copy has. */
  zoomedPast?: boolean;
}

/**
 * The status bar's first icon: whether changes are saved and, for a photo with a fast copy
 * (roadmap 10.4), whether Fast mode or High-res mode shows it. A fixed size, so state
 * changes don't move anything. It opens a menu that says so, gets the high-res file, and
 * sets when Fast mode is used. A save that failed takes its place, as a button.
 */
export function PhotoStatus({ save, fast, zoomedPast = false }: PhotoStatusProps) {
  const status = save?.status;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (status !== 'saving') return;
    const timer = setTimeout(() => setSlow(true), SAVING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [status]);

  if (save && (status === 'error' || status === 'conflict')) {
    const conflict = status === 'conflict';
    return (
      <IconButton
        aria-label={conflict ? 'Changed elsewhere — reload' : 'Not saved — retry'}
        title={conflict ? 'This version changed elsewhere — click to reload' : 'Not saved — click to retry'}
        size="2xs"
        variant="ghost"
        color="fg.error"
        minW="5"
        onClick={conflict ? () => location.reload() : save.retry}
      >
        <CloudAlert />
      </IconButton>
    );
  }
  const saving = status === 'saving' && slow;
  const saved = save ? (saving ? 'Saving…' : 'All changes saved') : null;
  if (!fast) {
    if (!saved) return null;
    return (
      <Center boxSize="5" color="fg.subtle" title={saved} aria-label={saving ? 'Saving' : 'Saved'}>
        {saving ? <Spinner size="xs" borderWidth="1.5px" /> : <CloudCheck size={14} />}
      </Center>
    );
  }

  const mode = fast.shown ? 'Fast mode' : 'High-res mode';
  const downloading = fast.progress !== null;
  const label = [saved, mode, downloading && 'downloading the high-res file'].filter(Boolean).join(' · ');
  return (
    <Menu.Root positioning={{ placement: 'top-start' }}>
      <Menu.Trigger asChild>
        <IconButton
          size="2xs"
          variant="ghost"
          minW="5"
          aria-label={label}
          title={label}
          data-fast-mode={fast.shown ? '' : undefined}
          color={zoomedPast ? 'orange.fg' : fast.shown ? 'fg.muted' : 'fg.subtle'}
        >
          {saving ? (
            <Spinner size="xs" borderWidth="1.5px" />
          ) : downloading ? (
            <ProgressCircle.Root value={Math.round(fast.progress! * 100)}>
              {/* The size of the icons it stands in for (the recipe sizes the circle). */}
              <ProgressCircle.Circle css={{ '--size': '14px', '--thickness': '2px' }}>
                <ProgressCircle.Track />
                <ProgressCircle.Range />
              </ProgressCircle.Circle>
            </ProgressCircle.Root>
          ) : fast.shown ? (
            <CloudLightning size={14} />
          ) : (
            <CloudCheck size={14} />
          )}
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content maxW="72">
            <Stack gap="1" px="2" py="1.5">
              <Text textStyle="sm" fontWeight="medium">
                {mode}
              </Text>
              <Text textStyle="xs" color="fg.muted">
                {fast.shown
                  ? 'A lighter copy of the photo, quick to download: edits apply to the high-res file all the same.'
                  : 'The photo’s high-res file, with all its detail.'}
                {fast.shown && zoomedPast && ' Zoomed in this far, it shows less detail than the high-res file.'}
              </Text>
              {saved && (
                <Text textStyle="xs" color="fg.subtle">
                  {saved}
                </Text>
              )}
              {fast.error && (
                <Text textStyle="xs" color="fg.error">
                  {fast.error}
                </Text>
              )}
            </Stack>
            {fast.shown &&
              (downloading ? (
                <Box px="2" pb="1.5">
                  <Text textStyle="xs" fontFamily="numeric" fontVariantNumeric="tabular-nums">
                    High-res: {Math.round(fast.progress! * 100)} % of {formatBytes(fast.fileSize)}
                  </Text>
                </Box>
              ) : (
                <Menu.Item value="high-res" onClick={() => void fast.highRes().catch(() => {})}>
                  <CloudCheck /> Switch to High-res ({formatBytes(fast.fileSize)})
                </Menu.Item>
              ))}
            <Menu.Separator />
            <FastModePreferenceGroup />
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

function FastModePreferenceGroup() {
  const preference = useFastModePreference();
  return (
    <Menu.ItemGroup>
      <Menu.ItemGroupLabel>Open photos in Fast mode</Menu.ItemGroupLabel>
      <Menu.RadioItemGroup
        value={preference}
        onValueChange={(e) => setFastModePreference(e.value as typeof preference)}
      >
        {FAST_MODE_PREFERENCES.map((p) => (
          <Menu.RadioItem key={p.value} value={p.value}>
            <Stack gap="0">
              <Text>{p.label}</Text>
              <Text textStyle="xs" color="fg.muted">
                {p.description}
              </Text>
            </Stack>
            <Menu.ItemIndicator />
          </Menu.RadioItem>
        ))}
      </Menu.RadioItemGroup>
    </Menu.ItemGroup>
  );
}
