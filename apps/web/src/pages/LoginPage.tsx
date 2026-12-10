import { Alert, Button, Field, Input, Stack, Text } from '@chakra-ui/react';
import { useState } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { useAuthConfig, useLogin, useMe } from '../api/hooks.ts';
import { EntryLayout, hasSignup } from '../components/EntryLayout.tsx';

/** Where to go once signed in: `next`, if it's one of ours. */
export function useNext() {
  const [params] = useSearchParams();
  const next = params.get('next');
  return next?.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function LoginPage() {
  const [params] = useSearchParams();
  const { search } = useLocation();
  const next = useNext();
  const { data: me } = useMe();
  const { data: authConfig } = useAuthConfig();
  const [form, setForm] = useState({ email: '', password: '' });
  const login = useLogin();

  if (me) return <Navigate to={next} replace />;
  // Invitation links were made to this page once (`/login?invite=…`).
  if (params.get('invite')) return <Navigate to={`/signup${search}`} replace />;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    login.mutate(form);
  };
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <EntryLayout tab="login" title="Log in" subtitle="Your library, with your photos and their edits.">
      <Stack gap="4" as="form" onSubmit={submit}>
        <Field.Root required>
          <Field.Label>Email</Field.Label>
          <Input type="email" value={form.email} onChange={set('email')} autoComplete="email" autoFocus />
        </Field.Root>
        <Field.Root required>
          <Field.Label>Password</Field.Label>
          <Input
            type="password"
            value={form.password}
            onChange={set('password')}
            minLength={8}
            autoComplete="current-password"
          />
        </Field.Root>
        {login.error && (
          <Alert.Root status="error" size="sm">
            <Alert.Indicator />
            <Alert.Title>{login.error.message}</Alert.Title>
          </Alert.Root>
        )}
        <Button type="submit" colorPalette="orange" loading={login.isPending}>
          Log in
        </Button>
        {/* No sign-up tab to say it: accounts come from the admin's invitations only. */}
        {authConfig && !hasSignup(authConfig, null) && (
          <Text textStyle="xs" color="fg.muted" textAlign="center">
            The library is by invitation only.
          </Text>
        )}
      </Stack>
    </EntryLayout>
  );
}
