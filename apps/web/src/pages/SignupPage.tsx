import { Alert, Button, Field, Input, Link as ChakraLink, Spinner, Stack, Text } from '@chakra-ui/react';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { useAuthConfig, useInvitationCheck, useMe, useSignup } from '../api/hooks.ts';
import { EntryLayout, hasSignup } from '../components/EntryLayout.tsx';
import { INVITATION_FORM } from '../landing/copy.ts';
import { formatBytes } from '../lib/format.ts';
import { useNext } from './LoginPage.tsx';

/**
 * Signing up: with an invitation (`/signup?invite=…`, made at /admin) or where sign-ups
 * are open; on the landing page's instance otherwise, how to ask for an invitation.
 */
export function SignupPage() {
  const [params] = useSearchParams();
  const { search } = useLocation();
  const next = useNext();
  const { data: me } = useMe();
  const { data: authConfig } = useAuthConfig();
  const invite = params.get('invite');

  if (me) return <Navigate to={next} replace />;
  if (!authConfig && !invite) {
    return (
      <EntryLayout tab="signup" title="Sign up">
        <Spinner alignSelf="center" color="fg.muted" />
      </EntryLayout>
    );
  }
  if (!hasSignup(authConfig, invite)) return <Navigate to={`/login${search}`} replace />;
  if (invite || authConfig?.allowSignup) return <SignupForm invite={invite} />;

  return (
    <EntryLayout
      tab="signup"
      title="The library is by invitation"
      subtitle="Storage, previews, culling and sharing for your photos, tested by invitation only while it’s polished."
    >
      <Stack gap="3" align="center">
        <Button colorPalette="orange" w="full" asChild>
          <a href={INVITATION_FORM} target="_blank" rel="noreferrer">
            Request an invitation <ExternalLink />
          </a>
        </Button>
        <Text textStyle="xs" color="fg.muted" textAlign="center">
          Invited already? Open the link you were sent to sign up.
        </Text>
      </Stack>
    </EntryLayout>
  );
}

function SignupForm({ invite }: { invite: string | null }) {
  const invitation = useInvitationCheck(invite);
  const [form, setForm] = useState({ email: '', password: '', displayName: '' });
  const signup = useSignup();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    signup.mutate({ ...form, invitation: invite ?? undefined });
  };
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <EntryLayout
      tab="signup"
      title="Create your account"
      subtitle="A library for your photos and their edits, wherever you are."
    >
      <Stack gap="4" as="form" onSubmit={submit}>
        {invite && (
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
        <Field.Root required>
          <Field.Label>Name</Field.Label>
          <Input value={form.displayName} onChange={set('displayName')} autoComplete="name" autoFocus />
        </Field.Root>
        <Field.Root required>
          <Field.Label>Email</Field.Label>
          <Input type="email" value={form.email} onChange={set('email')} autoComplete="email" />
        </Field.Root>
        <Field.Root required>
          <Field.Label>Password</Field.Label>
          <Input
            type="password"
            value={form.password}
            onChange={set('password')}
            minLength={8}
            autoComplete="new-password"
          />
          <Field.HelperText>At least 8 characters.</Field.HelperText>
        </Field.Root>
        {signup.error && (
          <Alert.Root status="error" size="sm">
            <Alert.Indicator />
            <Alert.Title>{signup.error.message}</Alert.Title>
          </Alert.Root>
        )}
        <Button type="submit" colorPalette="orange" loading={signup.isPending} disabled={!!invite && !invitation.data}>
          Create account
        </Button>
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
      </Stack>
    </EntryLayout>
  );
}
