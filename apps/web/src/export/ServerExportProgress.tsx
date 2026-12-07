import {
  Box,
  Button,
  Center,
  CloseButton,
  HStack,
  IconButton,
  Image,
  Progress,
  Spinner,
  Stack,
  Text,
} from '@chakra-ui/react';
import type { ServerExportFile } from '@rawtisserie/api';
import { Download, ImageIcon, Share } from 'lucide-react';
import { useEffect } from 'react';
import { useMe } from '../api/hooks.ts';
import { formatBytes } from '../lib/format.ts';
import {
  type ShownExport,
  canShareFiles,
  cancelServerExport,
  deliverAll,
  deliverFile,
  dismissServerExport,
  fetching,
  loadServerExports,
  useServerExports,
} from './serverExports.ts';

/**
 * Exports rendered on the server (roadmap M6, server exports), on every page for an
 * admin. Unlike the browser's export, leaving the app doesn't stop them.
 */
export function ServerExportProgress() {
  const { data: me } = useMe();
  const admin = !!me?.isAdmin;
  useEffect(() => {
    if (admin) void loadServerExports();
  }, [admin]);
  const exports = useServerExports();
  if (!admin) return null;
  return exports.map((s) => (
    <ServerExportCard
      key={s.export.id}
      shown={s}
      onCancel={() => void cancelServerExport(s.export.id)}
      onDismiss={() => dismissServerExport(s.export.id)}
      onDeliver={(position) => deliverFile(s, position)}
      onDeliverAll={() => deliverAll(s)}
    />
  ));
}

interface CardProps {
  shown: ShownExport;
  onCancel: () => void;
  onDismiss: () => void;
  /** Save or share one file, right on the tap. */
  onDeliver: (position: number) => void;
  onDeliverAll: () => void;
  /** Whether these files can go to a share sheet (`/ui` shows both). */
  canShare?: (files: File[]) => boolean;
}

/**
 * An export on the server: each photo with its thumbnail once it's made, and its own
 * Share (or Save) as soon as it's here, while the others still render. The one rendering
 * has a bar; Share all / Save all once it's over. Shown in `/ui`.
 */
export function ServerExportCard({
  shown,
  onCancel,
  onDismiss,
  onDeliver,
  onDeliverAll,
  canShare = canShareFiles,
}: CardProps) {
  const e = shown.export;
  const total = e.files.length;
  const made = e.files.filter((f) => f.status === 'done').length;
  const finished = total - e.files.filter((f) => f.status === 'waiting').length;
  const running = e.status === 'running';
  // One at a time on the server: the first waiting is the one rendering.
  const rendering = running ? e.files.find((f) => f.status === 'waiting')?.position : undefined;
  const ready = Object.values(shown.files).map((r) => r.file);
  const shareAll = ready.length > 0 && canShare(ready);
  return (
    <Box
      w={{ base: 'calc(100vw - 2rem)', md: 'sm' }}
      p="3"
      bg="bg.panel"
      borderWidth="1px"
      borderRadius="l2"
      boxShadow="lg"
      role="status"
      aria-label="Export on the server"
      data-server-export={e.id}
    >
      <Stack gap="2">
        <HStack justify="space-between" gap="2">
          <HStack gap="2" minW="0">
            {running && <Spinner size="sm" color="orange.solid" flexShrink="0" />}
            <Text textStyle="sm" fontWeight="medium" fontVariantNumeric="tabular-nums" truncate>
              {running
                ? total === 1
                  ? 'Exporting…'
                  : `Exporting… ${finished} of ${total}`
                : e.status === 'cancelled'
                  ? 'Export cancelled'
                  : made === total
                    ? total === 1
                      ? 'Ready'
                      : `${total} photos ready`
                    : made
                      ? `${made} of ${total} ready`
                      : `Could not export ${total === 1 ? 'the photo' : 'the photos'}`}
            </Text>
          </HStack>
          {running ? (
            <Button size={{ base: 'sm', md: '2xs' }} variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          ) : (
            <CloseButton size={{ base: 'sm', md: '2xs' }} onClick={onDismiss} aria-label="Dismiss" />
          )}
        </HStack>
        <Stack gap="1" maxH={{ base: '50dvh', md: '80' }} overflowY="auto" mx="-1" px="1">
          {e.files.map((f) => (
            <FileRow
              key={f.position}
              shown={shown}
              file={f}
              rendering={f.position === rendering}
              canShare={canShare}
              onDeliver={() => onDeliver(f.position)}
            />
          ))}
        </Stack>
        {!running && made > 1 && (
          <Button
            size={{ base: 'md', md: 'xs' }}
            colorPalette="orange"
            variant="outline"
            disabled={ready.length === 0}
            onClick={onDeliverAll}
          >
            {shareAll ? <Share /> : <Download />}
            {shareAll ? 'Share all' : 'Save all'}
          </Button>
        )}
      </Stack>
    </Box>
  );
}

function FileRow({
  shown,
  file: f,
  rendering,
  canShare,
  onDeliver,
}: {
  shown: ShownExport;
  file: ServerExportFile;
  rendering: boolean;
  canShare: (files: File[]) => boolean;
  onDeliver: () => void;
}) {
  const ready = shown.files[f.position];
  // TIFFs don't show in a browser: an icon instead.
  const thumb = ready && ready.file.type !== 'image/tiff' ? ready.url : null;
  const share = ready && canShare([ready.file]);
  const cancelled = f.status === 'failed' && f.error === 'Cancelled';
  return (
    <HStack gap="2" py="0.5" data-export-file={f.position} data-status={f.status}>
      <Center boxSize="10" flexShrink="0" bg="bg.muted" borderRadius="l1" overflow="hidden" color="fg.subtle">
        {thumb ? (
          <Image
            src={thumb}
            alt=""
            boxSize="full"
            objectFit="cover"
            onError={(ev) => (ev.currentTarget.hidden = true)}
          />
        ) : rendering ? (
          <Spinner size="xs" color="fg.subtle" />
        ) : (
          <ImageIcon size="16" />
        )}
      </Center>
      <Stack gap="1" flex="1" minW="0">
        <Text textStyle="xs" truncate color={f.status === 'done' ? 'fg' : 'fg.muted'}>
          {f.name}
        </Text>
        {f.status === 'waiting' &&
          (rendering ? (
            <Progress.Root value={null} size="xs" colorPalette="orange" aria-label={`Rendering ${f.name}`}>
              <Progress.Track>
                <Progress.Range />
              </Progress.Track>
            </Progress.Root>
          ) : (
            <Text textStyle="xs" color="fg.subtle">
              Waiting
            </Text>
          ))}
        {f.status === 'done' && f.size !== null && (
          <Text textStyle="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
            {formatBytes(f.size)}
          </Text>
        )}
        {f.status === 'failed' && (
          <Text textStyle="xs" color={cancelled ? 'fg.subtle' : 'fg.error'} lineClamp="2">
            {f.error}
          </Text>
        )}
      </Stack>
      {f.status === 'done' && (
        // Enabled once the file is here: a share sheet opens only right on the tap.
        <IconButton
          size={{ base: 'sm', md: 'xs' }}
          variant="ghost"
          colorPalette="orange"
          loading={fetching(shown, f)}
          aria-label={`${share ? 'Share' : 'Save'} ${f.name}`}
          title={share ? 'Share or save' : 'Save'}
          onClick={onDeliver}
        >
          {share ? <Share /> : <Download />}
        </IconButton>
      )}
    </HStack>
  );
}
