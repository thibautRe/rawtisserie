import { Button, HStack, Stack, Text } from '@chakra-ui/react';
import { type PhotoMetadata } from '@rawtisserie/pipeline';
import { Download } from 'lucide-react';
import { memo } from 'react';
import { AppMenu } from '../components/AppMenu.tsx';
import { captureLine } from '../lib/format.ts';
import { ZEN_HIDE } from './zen.tsx';
import { commandLabel } from '../lib/keys.ts';
import { HEADER_SIZE } from '../lib/headerSize.ts';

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
    <HStack px="3" py="2" borderBottomWidth="1px" gap="2" bg="bg.panel" {...ZEN_HIDE}>
      <AppMenu />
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
      <HStack gap="2" inert={loading || undefined}>
        {styles}
        {compare}
        <Button
          size={HEADER_SIZE}
          variant="outline"
          loading={exporting}
          loadingText="Exporting…"
          onClick={onExport}
          title={`Export (${commandLabel('Ctrl+E')})`}
        >
          <Download /> Export
        </Button>
        {actions}
      </HStack>
    </HStack>
  );
});
