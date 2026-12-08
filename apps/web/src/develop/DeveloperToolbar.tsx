import { Button, HStack, IconButton, Stack, Text } from '@chakra-ui/react';
import { type PhotoMetadata } from '@rawtisserie/pipeline';
import { Activity, ChevronLeft, Download, History } from 'lucide-react';
import { memo } from 'react';
import { AppMenu } from '../components/AppMenu.tsx';
import { captureLine } from '../lib/format.ts';
import { ZEN_HIDE } from './zen.tsx';
import { commandLabel } from '../lib/keys.ts';
import { HEADER_SIZE, HIDE_HEADER_LABELS, HeaderLabel } from '../lib/headerSize.tsx';
import type { PhonePanel } from './DeveloperView.tsx';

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
  /** On a phone (roadmap 10.2): Back in place of the app's menu, and buttons without labels. */
  phone?: boolean;
  /** Back to where the developer was opened from (the library). */
  onBack?: () => void;
  /** On a phone: what the controls' place shows, and the buttons that show the scopes or the history there. */
  panel?: PhonePanel | null;
  onPanel?: (panel: PhonePanel) => void;
}) {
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
      {phone && onBack ? (
        <IconButton size={HEADER_SIZE} variant="ghost" aria-label="Back to the library" onClick={onBack}>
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
          {exif.join(' · ')}
        </Text>
      </Stack>
      <HStack gap={phone ? '0' : '2'} inert={loading || undefined}>
        {panel !== null && onPanel && (
          <>
            <IconButton
              size={HEADER_SIZE}
              variant={panel === 'scopes' ? 'subtle' : 'ghost'}
              aria-label="Scopes"
              aria-pressed={panel === 'scopes'}
              title={panel === 'scopes' ? 'Back to the modules' : 'Scopes'}
              onClick={() => onPanel('scopes')}
            >
              <Activity />
            </IconButton>
            <IconButton
              size={HEADER_SIZE}
              variant={panel === 'history' ? 'subtle' : 'ghost'}
              aria-label="History"
              aria-pressed={panel === 'history'}
              title={panel === 'history' ? 'Back to the modules' : 'History'}
              onClick={() => onPanel('history')}
            >
              <History />
            </IconButton>
          </>
        )}
        {styles}
        {compare}
        <Button
          size={HEADER_SIZE}
          variant={phone ? 'ghost' : 'outline'}
          loading={exporting}
          loadingText={phone ? undefined : 'Exporting…'}
          onClick={onExport}
          aria-label="Export"
          title={`Export (${commandLabel('Ctrl+E')})`}
        >
          <Download /> <HeaderLabel>Export</HeaderLabel>
        </Button>
        {actions}
      </HStack>
    </HStack>
  );
});
