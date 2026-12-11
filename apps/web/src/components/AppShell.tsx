import { Box, Stack } from '@chakra-ui/react';
import { Outlet } from 'react-router';
import { ExportProgress } from '../export/ExportProgress.tsx';
import { ServerExportProgress } from '../export/ServerExportProgress.tsx';

/** Full-height page. Navigation lives in each page's toolbar (see `AppMenu`). */
export function AppShell() {
  return (
    // dvh: on phones, the height between the browser's toolbars as they are now.
    <Box as="main" h="100dvh">
      <Outlet />
      {/* Exports keep going from one page to the next: the browser's, and the server's (admins). */}
      <Stack data-export-panels position="fixed" bottom="4" left="4" zIndex="toast" gap="2" maxW="calc(100vw - 2rem)">
        <ExportProgress />
        <ServerExportProgress />
      </Stack>
    </Box>
  );
}
