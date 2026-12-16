import {
  Box,
  Card,
  Flex,
  type FlexProps,
  HStack,
  Heading,
  Link as ChakraLink,
  Stack,
  Tabs,
  Text,
} from '@chakra-ui/react';
import { Aperture } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useAuthConfig, useMe } from '../api/hooks.ts';
import { libraryPath } from '../library/libraryView.ts';
import { useDocumentLook, useEntryLook } from '../lib/documentLook.ts';
import { useHomePath } from '../lib/homePath.ts';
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
 * The ways into the app signed out, one design for all: the logo, tabs for signing in
 * and signing up and, apart, the developer (each its own address), and a card with a
 * heading. Signed in, only the developer has a page here: the library takes the
 * account's tabs' place.
 */
export function EntryLayout({
  tab,
  title,
  subtitle,
  card,
  below,
  children,
  ...props
}: {
  tab: EntryTab;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** The card's own props (the developer's drop highlight). */
  card?: Card.RootProps;
  /** Under the card (the developer's samples). */
  below?: React.ReactNode;
} & FlexProps) {
  // The landing page's look, which the app fades from once signed in.
  useDocumentLook(useEntryLook());
  const { data: me } = useMe();
  const { data: config } = useAuthConfig();
  const [params] = useSearchParams();
  const home = useHomePath();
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
      <Stack gap="6" w="full" maxW="md" align="center">
        <Link to={home} aria-label="RAWtisserie home">
          <Logo size="lg" tagline />
        </Link>
        <Stack gap="3" w="full">
          {/* Undefined is still asking: the account's tabs, as most who come here are signed out. */}
          <EntryTabs tab={tab} signup={hasSignup(config, params.get('invite'))} signedIn={!!me} />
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
        {below}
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

/** A group of tabs, drawn as the enclosed variant's list. */
function TabGroup({ children, grow }: { children: React.ReactNode; grow?: boolean }) {
  return (
    <Box display="flex" flex={grow ? '1' : 'none'} bg="bg.muted" borderRadius="l3" p="1" gap="1">
      {children}
    </Box>
  );
}

/**
 * The tabs: links, so each page has its address; `next` and an invitation go along.
 * Signing in and signing up together, the developer apart. Signed in, the library
 * instead of the account's tabs.
 */
export function EntryTabs({ tab, signup, signedIn }: { tab: EntryTab; signup: boolean; signedIn?: boolean }) {
  const [params] = useSearchParams();
  const account = new URLSearchParams();
  for (const key of ['next', 'invite']) {
    const value = params.get(key);
    if (value) account.set(key, value);
  }
  const search = account.size ? `?${account}` : '';
  return (
    // Manual: arrows move the focus, and Enter follows the link.
    <Tabs.Root value={tab} variant="enclosed" activationMode="manual">
      <Tabs.List w="full" aria-label="RAWtisserie" bg="transparent" p="0" gap="2">
        <TabGroup grow>
          {signedIn ? (
            <Tabs.Trigger value="library" flex="1" justifyContent="center" asChild>
              <Link to={libraryPath()}>Library</Link>
            </Tabs.Trigger>
          ) : (
            <>
              <Tabs.Trigger value="login" flex="1" justifyContent="center" asChild>
                <Link to={`/login${search}`}>Log in</Link>
              </Tabs.Trigger>
              {signup && (
                <Tabs.Trigger value="signup" flex="1" justifyContent="center" asChild>
                  <Link to={`/signup${search}`}>Sign up</Link>
                </Tabs.Trigger>
              )}
            </>
          )}
        </TabGroup>
        <TabGroup>
          <Tabs.Trigger value="develop" px="4" asChild>
            <Link to="/develop">
              <Aperture /> Develop
            </Link>
          </Tabs.Trigger>
        </TabGroup>
      </Tabs.List>
    </Tabs.Root>
  );
}
