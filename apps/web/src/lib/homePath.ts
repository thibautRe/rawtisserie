import { useAuthConfig, useMe } from '../api/hooks.ts';

/**
 * Where the logo leads, the project's home page: `/` signed out (the landing page where
 * the instance shows one, else the sign-in page), `/home` signed in where there's a
 * landing page (`/` is then the library), `/` otherwise.
 */
export function useHomePath(): string {
  const { data: me } = useMe();
  const { data: config } = useAuthConfig();
  return me && config?.landingPage ? '/home' : '/';
}
