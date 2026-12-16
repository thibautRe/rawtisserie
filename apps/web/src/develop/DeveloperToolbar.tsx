import { Button, HStack, IconButton, Menu, Portal, Spinner, Stack, Text } from '@chakra-ui/react';
import { type PhotoMetadata } from '@rawtisserie/pipeline';
import {
  Activity,
  ChevronLeft,
  Download,
  Ellipsis,
  History,
  Palette,
  Redo2,
  SplitSquareHorizontal,
  Undo2,
} from 'lucide-react';
import { memo } from 'react';
import { AppMenu } from '../components/AppMenu.tsx';
import { captureLine, formatAperture, formatExposureTime, formatFocal, formatIso } from '../lib/format.ts';
import { ZEN_HIDE } from './zen.tsx';
import { commandLabel } from '../lib/keys.ts';
import { HEADER_SIZE, HIDE_HEADER_LABELS, HeaderLabel } from '../lib/headerSize.tsx';
import type { PhoneMenu, PhonePanel } from './DeveloperView.tsx';

/** Memoised, like the panels: a slider drag or a new frame leaves it alone. */
export const Toolbar = memo(function Toolbar({
  filename,
  metadata,
  loading,
  versions,
  styles,
  compare,
  exporting,
  actions,
  onExport,
  phone = false,
  onBack,
  panel = null,
  onPanel,
  onMenu,
  undo,
}: {
  filename: string;
  metadata: PhotoMetadata | null;
  /** The photo isn't in yet: what acts on it is off. */
  loading: boolean;
  versions: React.ReactNode;
  /** The styles menu, with an account. */
  styles: React.ReactNode;
  /** The Compare button and its menu. */
  compare: React.ReactNode;
  exporting: boolean;
  actions: React.ReactNode;
  /** Opens the export dialog. */
  onExport: () => void;
  /** On a phone (roadmap 10.2): buttons without labels. */
  phone?: boolean;
  /** Back to where the developer was opened from (the library). */
  onBack?: () => void;
  /** On a phone: what the controls' place shows, and the buttons that show the scopes or the history there. */
  panel?: PhonePanel | null;
  onPanel?: (panel: PhonePanel) => void;
  /** On a phone: opens the styles' or Compare's menu (`styles` and `compare`, detached). */
  onMenu?: (menu: PhoneMenu) => void;
  /** On a phone, undo and redo in the header: there's no keyboard for their shortcuts. */
  undo?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
}) {
  // The settings only, condensed (`35mm ƒ/9 1/8 ISO 100`): room for the header's buttons. The
  // whole line, lens and camera included, on hover.
  const settings = [
    formatFocal(metadata?.focalLength)?.replace(' ', ''),
    formatAperture(metadata?.fNumber),
    formatExposureTime(metadata?.exposureTime),
    formatIso(metadata?.iso),
  ].filter(Boolean);
  const exif = captureLine({
    focalLength: metadata?.focalLength ?? null,
    fNumber: metadata?.fNumber ?? null,
    exposureTime: metadata?.exposureTime ?? null,
    iso: metadata?.iso ?? null,
    lens: metadata?.lensModel ?? null,
    make: metadata?.make ?? null,
    model: metadata?.model ?? null,
  });

  return (
    <HStack
      px={phone ? '2' : '3'}
      py="2"
      borderBottomWidth="1px"
      gap={phone ? '1' : '2'}
      bg="bg.panel"
      css={phone ? HIDE_HEADER_LABELS : undefined}
      data-developer-header=""
      {...ZEN_HIDE}
    >
      {/* From the library: back to it, as on a phone (the app menu is the library's). */}
      {onBack ? (
        <IconButton
          size={HEADER_SIZE}
          variant="ghost"
          aria-label="Back to the library"
          title="Back to the library (Esc)"
          onClick={onBack}
        >
          <ChevronLeft />
        </IconButton>
      ) : (
        <AppMenu />
      )}
      {/* Two small lines, within the height of the header's buttons (as the library's). */}
      <Stack gap="0" minW="0" flex="1">
        <HStack gap="1" minW="0" h="4">
          <Text textStyle="xs" fontWeight="semibold" truncate>
            {filename}
          </Text>
          {versions}
        </HStack>
        <Text textStyle="2xs" fontFamily="numeric" color="fg.muted" truncate title={exif.join(' · ')}>
          {settings.join('\u2002')}
        </Text>
      </Stack>
      {phone ? (
        <HStack gap="0" inert={loading || undefined}>
          {undo && (
            <>
              <IconButton
                size={HEADER_SIZE}
                variant="ghost"
                aria-label="Undo"
                disabled={!undo.canUndo}
                onClick={undo.onUndo}
              >
                <Undo2 />
              </IconButton>
              <IconButton
                size={HEADER_SIZE}
                variant="ghost"
                aria-label="Redo"
                disabled={!undo.canRedo}
                onClick={undo.onRedo}
              >
                <Redo2 />
              </IconButton>
            </>
          )}
          {actions}
          <PhoneMenu
            panel={panel}
            onPanel={onPanel}
            hasStyles={!!styles}
            onMenu={onMenu}
            exporting={exporting}
            onExport={onExport}
          />
          {/* Their menus, opened from it: no buttons of their own. */}
          {styles}
          {compare}
        </HStack>
      ) : (
        <HStack gap="2" inert={loading || undefined}>
          {styles}
          {compare}
          <Button
            size={HEADER_SIZE}
            variant="outline"
            loading={exporting}
            loadingText="Exporting…"
            onClick={onExport}
            aria-label="Export"
            title={`Export (${commandLabel('Ctrl+E')})`}
          >
            <Download /> <HeaderLabel>Export</HeaderLabel>
          </Button>
          {actions}
        </HStack>
      )}
    </HStack>
  );
});

/**
 * On a phone, everything the header does but going back, in one menu (roadmap 10.2): what
 * the controls' place shows, the styles' and Compare's menus (opened in its place, under
 * the header: a submenu wouldn't fit beside it) and Export.
 */
function PhoneMenu({
  panel,
  onPanel,
  hasStyles,
  onMenu,
  exporting,
  onExport,
}: {
  panel: PhonePanel | null;
  onPanel?: (panel: PhonePanel) => void;
  hasStyles: boolean;
  onMenu?: (menu: PhoneMenu) => void;
  exporting: boolean;
  onExport: () => void;
}) {
  return (
    <Menu.Root
      positioning={{ placement: 'bottom-end' }}
      onSelect={({ value }) => {
        if (value === 'export') onExport();
        // Shown in the controls' place, until its own close button.
        else if (value === 'scopes' || value === 'history') onPanel?.(value);
        // Once this one has closed, or its closing takes the other's opening for a click outside.
        else if (value === 'styles' || value === 'compare') setTimeout(() => onMenu?.(value));
      }}
    >
      <Menu.Trigger asChild>
        <IconButton size={HEADER_SIZE} variant="ghost" aria-label="Developer menu">
          {exporting ? <Spinner size="sm" /> : <Ellipsis />}
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="52">
            {panel !== null && onPanel && (
              <>
                <Menu.Item value="scopes" disabled={panel === 'scopes'}>
                  <Activity />
                  Scopes
                </Menu.Item>
                <Menu.Item value="history" disabled={panel === 'history'}>
                  <History />
                  History
                </Menu.Item>
                <Menu.Separator />
              </>
            )}
            {hasStyles && (
              <Menu.Item value="styles">
                <Palette />
                Styles…
              </Menu.Item>
            )}
            <Menu.Item value="compare">
              <SplitSquareHorizontal />
              Compare…
            </Menu.Item>
            <Menu.Item value="export" disabled={exporting}>
              <Download />
              {exporting ? 'Exporting…' : 'Export…'}
            </Menu.Item>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
