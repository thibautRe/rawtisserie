import { Card, Flex, type FlexProps, HStack, Heading, Link as ChakraLink, Stack, Tabs, Text } from '@chakra-ui/react';
import { Link, useSearchParams } from 'react-router';
import { useAuthConfig, useMe } from '../api/hooks.ts';
import { Logo } from './Logo.tsx';

export type EntryTab = 'develop' | 'login' | 'signup';

/**
 * Whether the sign-up tab is there: with sign-ups open, an invitation in hand, or the
 * landing page's instance, where it says how to ask for an invitation.
 */
export function hasSignup(config: { allowSignup: boolean; landingPage: boolean } | undefined, invite: string | null) {
  return !!invite || !!config?.allowSignup || !!config?.landingPage;
}

/**
 * The ways into the app signed out, one design for all: the logo, tabs between the
 * developer, signing in and signing up (each its own address), and a card with a
 * heading. Signed in, only the developer has a page here, and no tabs.
 */
export function EntryLayout({
  tab,
  title,
  subtitle,
  corner,
  card,
  children,
  ...props
}: {
  tab: EntryTab;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** In the page's top left corner (the developer's app menu). */
  corner?: React.ReactNode;
  /** The card's own props (the developer's drop highlight). */
  card?: Card.RootProps;
} & FlexProps) {
  const { data: me } = useMe();
  const { data: config } = useAuthConfig();
  const [params] = useSearchParams();
  return (
    // From the top, not centred: the logo and the tabs stay put as the tabs change cards.
    <Flex
      h="full"
      overflowY="auto"
      justify="center"
      align="flex-start"
      px="4"
      pt={{ base: '16', md: '14vh' }}
      pb="8"
      position="relative"
      {...props}
    >
      {corner}
      <Stack gap="6" w="full" maxW="md" align="center">
        <Logo size="lg" tagline />
        <Stack gap="3" w="full">
          {/* Undefined is still asking: shown, as most who come here are signed out. */}
          {!me && <EntryTabs tab={tab} signup={hasSignup(config, params.get('invite'))} />}
          <Card.Root w="full" {...card}>
            <Card.Body gap="5">
              <Stack gap="1.5" textAlign="center" align="center">
                <Heading size="xl">{title}</Heading>
                {subtitle && (
                  <Text textStyle="sm" color="fg.muted" textWrap="balance">
                    {subtitle}
                  </Text>
                )}
              </Stack>
              {children}
            </Card.Body>
          </Card.Root>
        </Stack>
        <HStack justify="center" gap="4" textStyle="xs">
          <ChakraLink asChild color="fg.subtle">
            <Link to="/terms">Terms</Link>
          </ChakraLink>
          <ChakraLink asChild color="fg.subtle">
            <Link to="/privacy">Privacy</Link>
          </ChakraLink>
        </HStack>
      </Stack>
    </Flex>
  );
}

/** The tabs: links, so each page has its address; `next` and an invitation go along. */
export function EntryTabs({ tab, signup }: { tab: EntryTab; signup: boolean }) {
  const [params] = useSearchParams();
  const account = new URLSearchParams();
  for (const key of ['next', 'invite']) {
    const value = params.get(key);
    if (value) account.set(key, value);
  }
  const search = account.size ? `?${account}` : '';
  return (
    // Manual: arrows move the focus, and Enter follows the link.
    <Tabs.Root value={tab} variant="enclosed" activationMode="manual" fitted>
      <Tabs.List w="full" aria-label="RAWtisserie">
        <Tabs.Trigger value="develop" asChild>
          <Link to="/develop">Develop</Link>
        </Tabs.Trigger>
        <Tabs.Trigger value="login" asChild>
          <Link to={`/login${search}`}>Log in</Link>
        </Tabs.Trigger>
        {signup && (
          <Tabs.Trigger value="signup" asChild>
            <Link to={`/signup${search}`}>Sign up</Link>
          </Tabs.Trigger>
        )}
      </Tabs.List>
    </Tabs.Root>
  );
}
