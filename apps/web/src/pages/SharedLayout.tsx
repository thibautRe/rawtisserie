/**
 * A share, as its audience opens it (roadmap 8.18): `/shared/<key>`, the share's id for
 * an account it's shared with, or a link's token for anyone with the link. Its pages are
 * the library's and the developer's, through the share's scope (`LibraryScope`) and with
 * what its role allows (`LibraryAccess`: view only, the originals if it gives them).
 */
import { Button, Center, Heading, Spinner, Stack, Text } from '@chakra-ui/react';
import { useMemo } from 'react';
import { Link, Navigate, Outlet, useLocation, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { useSharedLibrary } from '../api/shares.ts';
import { type LibraryAccess, LibraryAccessProvider } from '../lib/libraryAccess.tsx';
import { LibraryScopeProvider, shareScope } from '../lib/libraryScope.tsx';

/** Opens the share (`:key`) and gives its pages its scope. */
export function SharedLayout() {
  const key = useParams().key!;
  const location = useLocation();
  const { data: share, error } = useSharedLibrary(key);
  const scope = useMemo(() => share && shareScope(key, share), [key, share]);
  const access = useMemo<LibraryAccess | null>(
    () => (share ? { edit: false, originals: share.allowOriginals, metadata: share.showMetadata } : null),
    [share],
  );
  if (error instanceof ApiError && error.status === 401)
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (error)
    return (
      <Center h="full" p="6">
        <Stack align="center" gap="3" textAlign="center" maxW="md">
          <Heading size="lg">This share can’t be opened</Heading>
          <Text color="fg.muted">
            {error instanceof ApiError && error.status === 404
              ? 'The link may have expired or been revoked, or the share was stopped. Ask whoever sent it.'
              : error.message}
          </Text>
          <Button asChild variant="outline">
            <Link to="/">Go to your library</Link>
          </Button>
        </Stack>
      </Center>
    );
  if (!scope)
    return (
      <Center h="full">
        <Spinner color="orange.solid" />
      </Center>
    );
  return (
    <LibraryScopeProvider value={scope}>
      <LibraryAccessProvider value={access!}>
        <Outlet />
      </LibraryAccessProvider>
    </LibraryScopeProvider>
  );
}
