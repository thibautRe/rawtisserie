import {
  Alert,
  Box,
  Button,
  Card,
  Center,
  Field,
  HStack,
  Input,
  Link as ChakraLink,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { useAuthConfig, useInvitationCheck, useLogin, useMe, useSignup } from '../api/hooks.ts';
import { Logo } from '../components/Logo.tsx';
import { formatBytes } from '../lib/format.ts';
import { INVITATION_FORM } from '../landing/copy.ts';

export function LoginPage() {
  const [params] = useSearchParams();
  const next = params.get('next')?.startsWith('/') ? params.get('next')! : '/';
  const { data: me } = useMe();
  const { data: authConfig } = useAuthConfig();
  // An invitation link (`/login?invite=…`, made at /admin) opens the sign-up form.
  const invite = params.get('invite');
  const invitation = useInvitationCheck(invite);
  const [mode, setMode] = useState<'login' | 'signup'>(invite ? 'signup' : 'login');
  const [form, setForm] = useState({ email: '', password: '', displayName: '' });
  const login = useLogin();
  const signup = useSignup();
  const pending = login.isPending || signup.isPending;
  const error = (mode === 'login' ? login.error : signup.error)?.message;

  if (me) return <Navigate to={next} replace />;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'login') login.mutate({ email: form.email, password: form.password });
    else signup.mutate({ ...form, invitation: invite ?? undefined });
  };
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <Center h="full" p="4">
      <Stack gap="6" w="full" maxW="sm" align="center">
        <Logo size="xl" tagline />
        <Card.Root w="full" as="form" onSubmit={submit}>
          <Card.Body>
            <Stack gap="4">
              {mode === 'signup' && invite && (
                <Alert.Root status={invitation.isError ? 'error' : 'info'} size="sm">
                  <Alert.Indicator />
                  <Alert.Title>
                    {invitation.isError
                      ? invitation.error.message
                      : invitation.data
                        ? `You’re invited, with ${
                            invitation.data.storageQuota === null
                              ? 'unlimited storage'
                              : `${formatBytes(invitation.data.storageQuota)} of storage`
                          } for your photos.`
                        : 'Checking your invitation…'}
                  </Alert.Title>
                </Alert.Root>
              )}
              {mode === 'signup' && (
                <Field.Root required>
                  <Field.Label>Name</Field.Label>
                  <Input value={form.displayName} onChange={set('displayName')} autoComplete="name" />
                </Field.Root>
              )}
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
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                />
                {mode === 'signup' && <Field.HelperText>At least 8 characters.</Field.HelperText>}
              </Field.Root>
              {error && (
                <Alert.Root status="error" size="sm">
                  <Alert.Indicator />
                  <Alert.Title>{error}</Alert.Title>
                </Alert.Root>
              )}
              <Button
                type="submit"
                colorPalette="orange"
                loading={pending}
                disabled={mode === 'signup' && !!invite && !invitation.data}
              >
                {mode === 'login' ? 'Log in' : 'Create account'}
              </Button>
              {mode === 'signup' && (
                <Text textStyle="xs" color="fg.muted">
                  By creating an account, you agree to the{' '}
                  <ChakraLink asChild color="orange.fg">
                    <Link to="/terms">terms of service</Link>
                  </ChakraLink>{' '}
                  and the{' '}
                  <ChakraLink asChild color="orange.fg">
                    <Link to="/privacy">privacy policy</Link>
                  </ChakraLink>
                  .
                </Text>
              )}
            </Stack>
          </Card.Body>
        </Card.Root>
        {/* Without sign-ups, an account comes with an invitation: said as /develop says it. */}
        {authConfig && !authConfig.allowSignup && !invite && (
          <Text textStyle="sm" color="fg.muted" textAlign="center" textWrap="balance">
            No account yet? The library is by invitation only for now.
            {authConfig.landingPage && (
              <>
                {' '}
                <ChakraLink href={INVITATION_FORM} target="_blank" rel="noreferrer" color="orange.fg">
                  Request an invitation
                </ChakraLink>
              </>
            )}
          </Text>
        )}
        {(authConfig?.allowSignup || invite) && (
          <Text textStyle="sm" color="fg.muted">
            {mode === 'login' ? 'New here? ' : 'Already have an account? '}
            <ChakraLink as="button" color="orange.fg" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
              {mode === 'login' ? 'Create an account' : 'Log in'}
            </ChakraLink>
          </Text>
        )}
        <Box textAlign="center">
          <Text textStyle="sm" color="fg.muted">
            The developer needs no account.{' '}
            <ChakraLink asChild color="orange.fg">
              <Link to="/develop">Open it</Link>
            </ChakraLink>
          </Text>
          <HStack justify="center" gap="4" mt="3" textStyle="xs">
            <ChakraLink asChild color="fg.subtle">
              <Link to="/terms">Terms</Link>
            </ChakraLink>
            <ChakraLink asChild color="fg.subtle">
              <Link to="/privacy">Privacy</Link>
            </ChakraLink>
          </HStack>
        </Box>
      </Stack>
    </Center>
  );
}
