import '@fontsource-variable/geologica';
import '@fontsource-variable/lilex';
import { ChakraProvider } from '@chakra-ui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { setOriginalsUser } from './api/originals.ts';
import type { User } from '@rawtisserie/api';
import { Toaster } from './components/toaster.tsx';
import { APP_TITLE } from './landing/copy.ts';
import { markLookShown, registerLookColors, startLook } from './lib/documentLook.ts';
import { router } from './router.tsx';
import { system } from './theme.ts';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});

// The originals kept in the browser are the signed-in user's: follow who that is, as soon
// as it's known (before any page opens a photo).
queryClient.getQueryCache().subscribe(({ query }) => {
  if (query.queryKey[0] === 'me' && query.state.status === 'success')
    setOriginalsUser((query.state.data as User | null)?.id ?? null);
});

// `index.html` has the landing page's title, for link previews; the landing page sets it again.
document.title = APP_TITLE;

registerLookColors();
startLook();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ChakraProvider value={system}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster />
      </QueryClientProvider>
    </ChakraProvider>
  </StrictMode>,
);

// Changes of look fade once the app has moved from the page it opened on, which starts in its
// own look (`documentLook.ts`).
const opened = router.state.location;
const stopWatching = router.subscribe(({ location }) => {
  if (location === opened) return;
  stopWatching();
  markLookShown();
});
