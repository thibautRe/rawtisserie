import { Box, Button, CloseButton, HStack, Progress, Stack, Text } from '@chakra-ui/react';
import { Download, Share } from 'lucide-react';
import { useEffect } from 'react';
import { useMe } from '../api/hooks.ts';
import {
  type ShownExport,
  canShareFiles,
  cancelServerExport,
  deliver,
  dismissServerExport,
  loadServerExports,
  useServerExports,
} from './serverExports.ts';

/**
 * Exports rendered on the server (roadmap M6, server exports), on every page for an
 * admin: n of N while the server works, then Save (or Share, on a phone) once the files
 * are here. Unlike the browser's export, leaving the app doesn't stop them.
 */
export function ServerExportProgress() {
  const { data: me } = useMe();
  const admin = !!me?.isAdmin;
  useEffect(() => {
    if (admin) void loadServerExports();
  }, [admin]);
  const exports = useServerExports();
  if (!admin) return null;
  return exports.map((s) => <ServerExportCard key={s.export.id} shown={s} />);
}

function ServerExportCard({ shown }: { shown: ShownExport }) {
  const e = shown.export;
  const total = e.files.length;
  const made = e.files.filter((f) => f.status === 'done').length;
  const failed = e.files.filter((f) => f.status === 'failed' && f.error !== 'Cancelled');
  const finished = total - e.files.filter((f) => f.status === 'waiting').length;
  const running = e.status === 'running';
  const share = shown.files && canShareFiles(shown.files);
  return (
    <Box
      w="xs"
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
        <HStack justify="space-between" align="start" gap="2">
          <Text textStyle="sm" fontWeight="medium" fontVariantNumeric="tabular-nums">
            {running
              ? `Exporting on the server: ${finished} of ${total} done`
              : made
                ? `${made === 1 ? e.files.find((f) => f.status === 'done')!.name : `${made} photos`} ready`
                : e.status === 'cancelled'
                  ? 'Export cancelled'
                  : `Could not export ${total === 1 ? 'the photo' : 'the photos'}`}
          </Text>
          {running ? (
            <Button size={{ base: 'sm', md: '2xs' }} variant="ghost" onClick={() => void cancelServerExport(e.id)}>
              Cancel
            </Button>
          ) : (
            <CloseButton
              size={{ base: 'sm', md: '2xs' }}
              onClick={() => dismissServerExport(e.id)}
              aria-label="Dismiss"
            />
          )}
        </HStack>
        {running && (
          <Progress.Root value={(finished / total) * 100} size="xs" colorPalette="orange">
            <Progress.Track>
              <Progress.Range />
            </Progress.Track>
          </Progress.Root>
        )}
        {!running && made > 0 && (
          // Enabled once the files are here: a share sheet opens only right on the tap.
          <Button
            size={{ base: 'md', md: 'xs' }}
            colorPalette="orange"
            loading={!shown.files}
            loadingText="Downloading…"
            onClick={() => deliver(shown)}
          >
            {share ? <Share /> : <Download />}
            {share ? 'Share or save' : made === 1 ? 'Save' : `Save ${made} files`}
          </Button>
        )}
        {failed.length > 0 && (
          <Stack gap="1" maxH="40" overflowY="auto">
            {failed.map((f) => (
              <Text key={f.position} textStyle="xs" color="fg.muted">
                <Text as="span" color="fg">
                  {f.name}
                </Text>
                : {f.error}
              </Text>
            ))}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}
