import { Center, Spinner } from '@chakra-ui/react';
import { Suspense, lazy } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuthConfig, useMe } from '../api/hooks.ts';
import { LibraryPage } from '../library/LibraryPage.tsx';

const LandingPage = lazy(async () => ({ default: (await import('../landing/LandingPage.tsx')).LandingPage }));

const waiting = (
  <Center h="full">
    <Spinner color="orange.solid" />
  </Center>
);

/**
 * `/`: the library, signed in. Signed out, the landing page where the instance shows one
 * (`LANDING_PAGE`, as rawtisserie.com does), else the sign-in page, as for any page that
 * needs an account. An address with a search (the library's filters, a photo selected:
 * links agents and people share) is the library's: it signs in first.
 */
export function HomePage() {
  const { data: me, isPending } = useMe();
  const { data: authConfig, isPending: configPending } = useAuthConfig();
  const location = useLocation();
  if (isPending) return waiting;
  if (me) return <LibraryPage />;
  if (!location.search && configPending) return waiting;
  if (!location.search && authConfig?.landingPage) {
    return (
      <Suspense fallback={waiting}>
        <LandingPage />
      </Suspense>
    );
  }
  return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
}
