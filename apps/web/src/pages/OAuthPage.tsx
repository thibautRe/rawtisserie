/**
 * Where an application signs in as the user (roadmap 8.17 phase 2: OAuth for MCP
 * clients, claude.ai's connectors): it sends the browser here (`/oauth/authorize`) with
 * its request; the user sees who asks, where they'll be sent back, and what it may do,
 * and agrees or not. The server checks the request (`GET /api/oauth/authorize`) and
 * makes the code (`POST`); either way the browser goes back to the application.
 */
import { Alert, Button, Card, Center, Field, Heading, Input, Spinner, Stack, Text } from '@chakra-ui/react';
import type { OAuthDecision, OAuthRequestInfo, TokenScope } from '@rawtisserie/api';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api/client.ts';
import { useMe } from '../api/hooks.ts';
import { ScopeChecklist } from '../components/agentScopes.tsx';
import { Logo } from '../components/Logo.tsx';

export function OAuthPage() {
  const [search] = useSearchParams();
  const params = useMemo(() => Object.fromEntries(search), [search]);
  const { data: me } = useMe();
  const request = useQuery({
    queryKey: ['oauth', search.toString()],
    queryFn: () => api.get<OAuthRequestInfo>(`/api/oauth/authorize?${search}`),
    retry: false,
    staleTime: Infinity,
  });
  const info = request.data;
  const decide = useMutation({
    mutationFn: (decision: OAuthDecision) => api.post<{ to: string }>('/api/oauth/authorize', decision),
    onSuccess: ({ to }) => window.location.assign(to),
  });

  // A request the application got wrong goes back to it, which says so.
  useEffect(() => {
    if (info?.kind === 'redirect') window.location.assign(info.to);
  }, [info]);

  if (!info || info.kind === 'redirect') {
    return (
      <Center h="full">
        {request.isError ? <Text color="fg.error">{request.error.message}</Text> : <Spinner color="orange.solid" />}
      </Center>
    );
  }
  return (
    <Center h="full" p="4">
      <Stack gap="6" w="full" maxW="md" align="center">
        <Logo size="lg" />
        {info.kind === 'error' ? (
          <Alert.Root status="error">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>This sign-in can’t go on</Alert.Title>
              <Alert.Description>{info.message}</Alert.Description>
            </Alert.Content>
          </Alert.Root>
        ) : (
          <Consent
            info={info}
            email={me?.email ?? ''}
            pending={decide.isPending}
            error={decide.error?.message}
            onDecide={(answer) => decide.mutate({ params, ...answer })}
          />
        )}
      </Stack>
    </Center>
  );
}

function Consent({
  info,
  email,
  pending,
  error,
  onDecide,
}: {
  info: Extract<OAuthRequestInfo, { kind: 'ask' }>;
  email: string;
  pending: boolean;
  error: string | undefined;
  onDecide: (answer: Omit<OAuthDecision, 'params'>) => void;
}) {
  // What it asked for, but never Delete unless the user ticks it (as in the settings).
  const [scopes, setScopes] = useState<TokenScope[]>(() => info.requested.filter((s) => s !== 'delete'));
  const [name, setName] = useState(info.client);
  return (
    <Card.Root w="full" data-oauth-consent>
      <Card.Body>
        <Stack gap="4">
          <Stack gap="1">
            <Heading size="md">Connect {info.client} to your library?</Heading>
            <Text textStyle="sm" color="fg.muted">
              {info.clientHost
                ? `${info.client} is described by ${info.clientHost}.`
                : `“${info.client}” is the name the application gave itself.`}{' '}
              It will act as you ({email}) in RAWtisserie, through its agent.
            </Text>
          </Stack>
          {info.loopback ? (
            <Alert.Root status="warning" size="sm">
              <Alert.Indicator />
              <Alert.Description>
                It sends you back to a program on this computer ({info.redirectHost}), such as Claude Code. Only allow
                it if you just started connecting from there.
              </Alert.Description>
            </Alert.Root>
          ) : (
            <Text textStyle="sm">
              Afterwards you go back to <strong>{info.redirectHost}</strong>.
            </Text>
          )}
          <ScopeChecklist scopes={scopes} onChange={setScopes} asked={info.requested} />
          <Field.Root>
            <Field.Label>Name</Field.Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
            <Field.HelperText>
              In Settings → Agents, where you can revoke it, and in the history of what it edits.
            </Field.HelperText>
          </Field.Root>
          {error && <Text color="fg.error">{error}</Text>}
          <Stack direction="row" justify="flex-end" gap="2">
            <Button variant="outline" disabled={pending} onClick={() => onDecide({ approve: false, scopes, name })}>
              Cancel
            </Button>
            <Button
              colorPalette="orange"
              loading={pending}
              disabled={!name.trim()}
              onClick={() => onDecide({ approve: true, scopes, name: name.trim() })}
            >
              Allow
            </Button>
          </Stack>
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}
