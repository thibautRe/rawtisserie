import { Center, Spinner } from '@chakra-ui/react';
import { Suspense, lazy } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuthConfig, useMe } from '../api/hooks.ts';
import { LibraryPage } from '../library/LibraryPage.tsx';

const loadLanding = () => import('../landing/LandingPage.tsx');
const LandingPage = lazy(async () => ({ default: (await loadLanding()).LandingPage }));

/**
 * The server sent the landing page's start (`data-landing`, server `landingPage.ts`): a
 * signed-out visit to `/` on an instance that shows it. No need to ask the API first,
 * and its code loads right away.
 */
const servedLanding = document.documentElement.hasAttribute('data-landing');
if (servedLanding) void loadLanding();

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
  if (me) return <LibraryPage />;
  // Served as the landing page: no need to wait for the API (should it say the visitor is
  // signed in after all, the library then).
  if (servedLanding && !location.search) return <Landing />;
  if (isPending) return waiting;
  if (!location.search && configPending) return waiting;
  if (!location.search && authConfig?.landingPage) return <Landing />;
  return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
}

/**
 * `/home`: the landing page, signed in too, where the instance shows one (no link leads
 * here from the library: it's for whoever wants both at hand). Elsewhere, `/`.
 */
export function LandingRoute() {
  const { data: authConfig, isPending } = useAuthConfig();
  if (isPending) return waiting;
  return authConfig?.landingPage ? <Landing /> : <Navigate to="/" replace />;
}

/** The landing page; nothing while its code loads (the page's background, no spinner). */
function Landing() {
  return (
    <Suspense fallback={null}>
      <LandingPage />
    </Suspense>
  );
}
