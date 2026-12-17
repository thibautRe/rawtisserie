import { Navigate, createBrowserRouter } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { RequireAuth } from './components/RequireAuth.tsx';
import { LibraryDevelopPage, LocalDevelopPage } from './develop/DevelopPage.tsx';
import { LibraryPage } from './library/LibraryPage.tsx';
import { HomePage, LandingRoute } from './pages/HomePage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SignupPage } from './pages/SignupPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { path: '/login', element: <LoginPage /> },
      // With an invitation or open sign-ups; else how to ask for an invitation, or /login.
      { path: '/signup', element: <SignupPage /> },
      // The developer works on local files without an account: nothing is uploaded.
      { path: '/develop', element: <LocalDevelopPage /> },
      // The UI's building blocks on one page (fonts loaded there only).
      { path: '/ui', lazy: async () => ({ Component: (await import('./pages/UiPage.tsx')).UiPage }) },
      // A share, opened by its audience (roadmap 8.18): signed in by its id, or anyone with a link's token.
      {
        path: '/shared/:key',
        lazy: async () => ({ Component: (await import('./pages/SharedLayout.tsx')).SharedLayout }),
        children: [
          { index: true, element: <LibraryPage /> },
          { path: 'versions/:id/develop', element: <LibraryDevelopPage /> },
        ],
      },
      // The terms of service and the privacy policy, for everyone.
      { path: '/terms', lazy: async () => ({ Component: (await import('./legal/LegalPage.tsx')).TermsPage }) },
      { path: '/privacy', lazy: async () => ({ Component: (await import('./legal/LegalPage.tsx')).PrivacyPage }) },
      // Logo ideas (M9), as SVG.
      { path: '/ui/logo', lazy: async () => ({ Component: (await import('./pages/LogoPage.tsx')).LogoPage }) },
      {
        path: '/ui/logo/earlier',
        lazy: async () => ({ Component: (await import('./pages/LogoPage.tsx')).LogoEarlierPage }),
      },
      // The library, signed in; signed out, the landing page or the sign-in page (`LANDING_PAGE`).
      { path: '/', element: <HomePage /> },
      // The landing page, signed in too (where the instance has one).
      { path: '/home', element: <LandingRoute /> },
      {
        element: <RequireAuth />,
        children: [
          { path: '/versions/:id/develop', element: <LibraryDevelopPage /> },
          // An application (an MCP client: claude.ai's connectors) signing in as the user.
          {
            path: '/oauth/authorize',
            lazy: async () => ({ Component: (await import('./pages/OAuthPage.tsx')).OAuthPage }),
          },
          // The tag manager was there, then in the settings: tags are managed from the library's filters.
          { path: '/tags', element: <Navigate to="/" replace /> },
          { path: '/settings/tags', element: <Navigate to="/" replace /> },
          // The user's account, storage and trash.
          {
            path: '/settings',
            lazy: async () => ({ Component: (await import('./pages/SettingsPage.tsx')).SettingsLayout }),
            children: [
              {
                index: true,
                lazy: async () => ({ Component: (await import('./pages/SettingsPage.tsx')).ProfileSettings }),
              },
              // Sharing between accounts (roadmap 8.18).
              {
                path: 'sharing',
                lazy: async () => ({ Component: (await import('./pages/SharingSettings.tsx')).SharingSettings }),
              },
              // Speed edit's keys (roadmap 2.6).
              {
                path: 'keyboard',
                lazy: async () => ({ Component: (await import('./pages/SettingsPage.tsx')).KeyboardSettings }),
              },
            ],
          },
          {
            path: '/settings/trash',
            lazy: async () => ({ Component: (await import('./pages/TrashPage.tsx')).TrashPage }),
          },
          // The instance, users' quotas and invitations, for admins.
          {
            path: '/admin',
            lazy: async () => ({ Component: (await import('./pages/AdminPage.tsx')).AdminLayout }),
            children: [
              { index: true, lazy: async () => ({ Component: (await import('./pages/AdminPage.tsx')).AdminOverview }) },
              { path: 'users', lazy: async () => ({ Component: (await import('./pages/AdminPage.tsx')).AdminUsers }) },
              {
                path: 'invitations',
                lazy: async () => ({ Component: (await import('./pages/AdminPage.tsx')).AdminInvitations }),
              },
            ],
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
