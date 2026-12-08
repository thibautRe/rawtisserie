/**
 * The landing page (roadmap M9): what signed-out visitors see at `/` where the instance
 * shows it (`LANDING_PAGE`, `HomePage`). What RAWtisserie is, the library's photos, a
 * demo of the developer on a sample RAW file, and the ways in: the public developer and
 * signing in. Roomier than the app (a page to read, not a tool), in the app's fonts and
 * colours.
 */
import {
  Box,
  Button,
  Container,
  Flex,
  Grid,
  Heading,
  HStack,
  Icon,
  Image,
  Link as ChakraLink,
  SimpleGrid,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  Aperture,
  ArrowRight,
  Bot,
  Cloud,
  ExternalLink,
  GalleryHorizontalEnd,
  GitFork,
  LockKeyhole,
  MapPinCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LogoMark, Tagline, Wordmark } from '../components/Logo.tsx';
import { useDocumentLook, useSystemLook } from '../lib/documentLook.ts';
import { APP_TITLE, HEADLINE, LANDING_TITLE } from './copy.ts';
import { showcasePath } from './handoff.ts';
// Screenshots of rawtisserie.com, signed in: the library at
// https://rawtisserie.com/?tag=Socials&selected=052225a6-9c60-41ce-b8ed-09a44b2c2e06 and the
// developer at https://rawtisserie.com/versions/052225a6-9c60-41ce-b8ed-09a44b2c2e06/develop
// (a Retina capture of the whole window, 3024 px wide, resized to 1600 and encoded as AVIF).
import developerScreen from './screens/developer.avif';
import libraryScreen from './screens/library.avif';
import { GALLERY_ROWS, GALLERY_ROWS_NARROW, type Photo, SAMPLES } from './samples.ts';
import { ShowcaseLink } from './ShowcaseLink.tsx';

const Demo = lazy(async () => ({ default: (await import('./Demo.tsx')).Demo }));

const REPOSITORY = 'https://github.com/thibautRe/rawtisserie';
/** Where to ask for an account while the library is by invitation only (a Google form). */
const INVITATION_FORM = 'https://forms.gle/9QYkryvZgP6NBGjW7';

export function LandingPage() {
  // The app is dark; the landing page follows the system, as visitors' sites do.
  useDocumentLook(useSystemLook());
  useEffect(() => {
    document.title = LANDING_TITLE;
    return () => void (document.title = APP_TITLE);
  }, []);
  const scroller = useRef<HTMLDivElement>(null);

  return (
    // The app's main is the window's height: the page scrolls in it.
    <Box ref={scroller} h="full" overflowY="auto" bg="bg" scrollBehavior="smooth">
      <Header scroller={scroller} />

      {/* ── Hero ───────────────────────────────────────────────────────────── */}
      <Container maxW="6xl" pt={{ base: '10', md: '20' }} pb={{ base: '8', md: '12' }}>
        <Stack gap={{ base: '5', md: '6' }} maxW="3xl">
          <Text
            fontFamily="label"
            textStyle="xs"
            textTransform="uppercase"
            letterSpacing="widest"
            color="orange.fg"
            fontWeight="semibold"
          >
            Photo library · RAW developer
          </Text>
          <Heading
            as="h1"
            fontSize={{ base: '4xl', sm: '5xl', md: '6xl' }}
            lineHeight="1.05"
            letterSpacing="-0.03em"
            fontWeight="700"
          >
            {HEADLINE.lead}{' '}
            <Box as="span" color="orange.fg">
              {HEADLINE.accent}
            </Box>
          </Heading>
          <Text textStyle={{ base: 'md', md: 'lg' }} color="fg.muted" maxW="2xl" lineHeight="1.6">
            Wherever you go, your photos are already there: the library on your phone, the developer on your laptop, the
            RAW files safe in one place.
          </Text>
          <Stack direction={{ base: 'column', sm: 'row' }} gap="3" pt="2">
            <Button size="lg" colorPalette="orange" borderRadius="full" px="7" asChild>
              <Link to="/develop">
                Try the developer <ArrowRight />
              </Link>
            </Button>
            <Button size="lg" variant="outline" borderRadius="full" px="7" asChild>
              <a href={INVITATION_FORM} target="_blank" rel="noreferrer">
                Request an invitation <ExternalLink />
              </a>
            </Button>
          </Stack>
          <HStack gap="2" color="fg.muted" textStyle="sm">
            <Icon size="sm" color="fg.subtle">
              <LockKeyhole />
            </Icon>
            <Text>The developer is free for everyone. Full access to the library is by invitation only, for now.</Text>
          </HStack>
        </Stack>
      </Container>

      {/* ── The library's photos ──────────────────────────────────────────── */}
      <Box px={{ base: '4', md: '8' }} maxW="1600px" mx="auto">
        <Gallery />
        <Text textAlign="center" textStyle="xs" color="fg.subtle" mt="3">
          Developed in RAWtisserie.
        </Text>
      </Box>

      {/* ── What it is ────────────────────────────────────────────────────── */}
      <Container maxW="6xl" py={{ base: '16', md: '24' }}>
        <Stack gap={{ base: '12', md: '20' }} mb={{ base: '12', md: '20' }}>
          <Screen
            icon={<GalleryHorizontalEnd />}
            title="A library that keeps up"
            text="One smooth grid for tens of thousands of photos. Cull in the loupe at 100 %, rate, flag and label, tag and file them into collections, and find any photo by camera, lens, date — or where it’s in focus."
            src={libraryScreen}
            alt="The library: filters on the left, the grid of photos, the selected photo’s details on the right"
          />
          <Screen
            icon={<Aperture />}
            title="A developer that respects the light"
            text="Scene-referred from the sensor to the screen: filmic tone mapping, color calibration, color balance, a contrast equalizer, glow and masks that follow edges. All of it runs right in your browser, with nothing to install."
            src={developerScreen}
            alt="The developer: the scopes and the history on the left, the photo in the middle, color balance’s controls on the right"
            flip
          />
        </Stack>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap={{ base: '4', md: '5' }}>
          <Feature
            icon={<Cloud />}
            title="Made for the cloud"
            text="Originals in the cloud, previews rendered on the server, every edit saved as you make it, with its whole history. Open a photo from any device, share a selection with a link, or send photos to another instance."
          />
          <Feature
            icon={<Bot />}
            title="Unleash agents, the safe way"
            text="Connect an AI assistant through the built-in MCP server to search, curate and edit your library. Every edit it makes lands in the history, where you can undo it; photos it deletes go to the trash, labelled with its name, and only you can empty it."
          />
        </SimpleGrid>
      </Container>

      {/* ── The demo ──────────────────────────────────────────────────────── */}
      <Box bg="bg.subtle" borderTopWidth="1px" borderBottomWidth="1px" borderColor="border.muted" scrollMarginTop="16">
        <Container maxW="6xl" py={{ base: '12', md: '20' }}>
          <Stack gap="3" mb={{ base: '6', md: '8' }} maxW="2xl">
            <Heading as="h2" fontSize={{ base: '2xl', md: '4xl' }} letterSpacing="-0.02em" lineHeight="1.15">
              Develop a RAW file, right here
            </Heading>
            <Text color="fg.muted" lineHeight="1.6">
              Try the developer on a sample RAW file, with a few basic controls.
            </Text>
          </Stack>
          <WhenNear root={scroller}>
            <Suspense fallback={<DemoPlaceholder />}>
              <Demo />
            </Suspense>
          </WhenNear>
        </Container>
      </Box>

      {/* ── Where it's going: what's open now, and what comes next ───────── */}
      <Container maxW="6xl" pt={{ base: '16', md: '24' }}>
        <Stack gap="3" mb={{ base: '6', md: '8' }} maxW="2xl">
          <Heading as="h2" fontSize={{ base: '2xl', md: '4xl' }} letterSpacing="-0.02em" lineHeight="1.15">
            Open now, and what comes next
          </Heading>
          <Text color="fg.muted" lineHeight="1.6">
            The developer is here for everyone, today. The library is being tested in a private beta before it opens.
          </Text>
        </Stack>
        <SimpleGrid columns={{ base: 1, md: 3 }} gap={{ base: '4', md: '5' }}>
          <Step
            when="Now · free"
            title="The developer"
            text="Open to everyone, without an account. Your RAW files are developed and exported in your browser."
            current
          />
          <Step
            when="Now · private beta"
            title="The library"
            text="Storage, previews, culling, sharing and agents, tested by invitation only while it’s polished."
            current
          />
          <Step
            when="Next · paid"
            title="The library, for everyone"
            text="Open to all as a paid service: you pay for what you store, not for the software you use."
          />
        </SimpleGrid>
      </Container>

      {/* ── Where photos are kept, and leaving with them ─────────────────── */}
      <Container maxW="6xl" py={{ base: '16', md: '24' }}>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap={{ base: '10', md: '16' }}>
          <Stack gap="3">
            <Icon size="lg" color="orange.fg">
              <MapPinCheck />
            </Icon>
            <Heading as="h2" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em">
              Made and stored in Europe
            </Heading>
            <Text color="fg.muted" lineHeight="1.6">
              RAWtisserie is built in Europe, and the library keeps your photos with OVHcloud, in France: your originals
              stay under European law. The public developer stores nothing at all: your file is developed right in the
              page.
            </Text>
          </Stack>
          <Stack gap="3">
            <Icon size="lg" color="orange.fg">
              <GitFork />
            </Icon>
            <Heading as="h2" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em">
              Open source, no lock-in
            </Heading>
            <Text color="fg.muted" lineHeight="1.6">
              RAWtisserie is free software under the AGPL. Your originals are never modified, and your whole library,
              edits and all, can move to another instance — including your own, run with Docker Compose.
            </Text>
          </Stack>
        </SimpleGrid>
      </Container>

      <Footer />
    </Box>
  );
}

/** How far the page scrolls before the header's tagline goes. */
const TAGLINE_UNTIL = 50;

function Header({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  // At the top of the page, the tagline under the name.
  const [top, setTop] = useState(true);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const follow = () => setTop(el.scrollTop <= TAGLINE_UNTIL);
    follow();
    el.addEventListener('scroll', follow, { passive: true });
    return () => el.removeEventListener('scroll', follow);
  }, [scroller]);
  return (
    <Box
      as="header"
      position="sticky"
      top="0"
      zIndex="sticky"
      bg="bg/80"
      backdropFilter="blur(12px)"
      borderBottomWidth="1px"
      borderColor="border.muted"
    >
      <Container maxW="6xl">
        <Flex h="14" align="center" gap="3">
          <HStack gap="2" asChild>
            <Link to="/" aria-label="RAWtisserie">
              <LogoMark size={28} />
              <Stack gap="0">
                <Wordmark fontSize="18px" />
                {/* Its row opens and closes as the tagline fades and slides in and out. */}
                <Box
                  data-testid="header-tagline"
                  data-shown={top || undefined}
                  display="grid"
                  gridTemplateRows={top ? '1fr' : '0fr'}
                  opacity={top ? 1 : 0}
                  transform={top ? 'none' : 'translateY(-4px)'}
                  transition="grid-template-rows 0.25s ease, opacity 0.25s ease, transform 0.25s ease"
                  css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                  aria-hidden={!top}
                >
                  {/* The footer's gap (4 px under a 20 px name), scaled to this one's 18 px. */}
                  <Box overflow="hidden" minH="0" display="flex" pt="3.5px">
                    <Tagline fontSize="11px" />
                  </Box>
                </Box>
              </Stack>
            </Link>
          </HStack>
          <HStack gap={{ base: '1', sm: '2' }} ms="auto">
            <Button size="sm" variant="ghost" asChild display={{ base: 'none', sm: 'inline-flex' }}>
              <Link to="/develop">Developer</Link>
            </Button>
            {/* Its note shows on hover or focus, just below it. */}
            <Box position="relative" className="group">
              <Button size="sm" variant="outline" borderRadius="full" px="4" asChild aria-describedby="login-note">
                <Link to="/login">Log in</Link>
              </Button>
              <Text
                id="login-note"
                position="absolute"
                top="calc(100% + 3px)"
                left="50%"
                transform="translateX(-50%)"
                whiteSpace="nowrap"
                pointerEvents="none"
                fontFamily="label"
                fontSize="2xs"
                textTransform="uppercase"
                letterSpacing="wider"
                color="fg.subtle"
                opacity="0"
                transition="opacity 0.15s"
                _groupHover={{ opacity: 1 }}
                _groupFocusWithin={{ opacity: 1 }}
              >
                Invite only
              </Text>
            </Box>
          </HStack>
        </Flex>
      </Container>
    </Box>
  );
}

/**
 * The edits, in rows that each fill the width at one height (each photo's width grows
 * with its aspect): `GALLERY_ROWS` on wide screens, `GALLERY_ROWS_NARROW` on phones. The
 * other set is hidden, and its images (lazy) aren't fetched.
 */
function Gallery() {
  const rows = (set: readonly (readonly Photo[])[], display: { base: string; md: string }) => (
    <Stack gap={{ base: '2', md: '3' }} display={display}>
      {set.map((row, r) => (
        <Flex key={row.map((p) => p.id).join()} gap={{ base: '2', md: '3' }} role="list">
          {row.map((p, i) => (
            <ShowcaseTile key={p.id} photo={p} first={r === 0 && i === 0} />
          ))}
        </Flex>
      ))}
    </Stack>
  );
  return (
    <Box role="group" aria-label="Photos developed in RAWtisserie">
      {rows(GALLERY_ROWS, { base: 'none', md: 'flex' })}
      {rows(GALLERY_ROWS_NARROW, { base: 'flex', md: 'none' })}
    </Box>
  );
}

/** What the gallery's hover (or keyboard focus) brings in: on the tile's link, a `group`. */
const SHOWN = '.group:is(:hover, :focus-visible) &';
/** Without a pointer that hovers (phones), the call to action stays. */
const NO_HOVER = '@media (hover: none)';
/** A tile too narrow for the call to action's icons (a portrait one, on a medium screen): its word alone. */
const NARROW_TILE = '@container (max-width: 130px)';
/** A little past where it lands, then back: things snap in. */
const SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

/**
 * A photo of the gallery, which opens in the developer (its version in the showcase's
 * share, with its whole history). Hovered, a solid call to action pops up: nothing dims
 * or tints the photo itself.
 */
/**
 * A photo of the gallery, opening it in the developer. Its "Edit" pops up on hover; on
 * touch screens (no hover), the first photo's is always shown, enough to say they all open.
 */
function ShowcaseTile({ photo: p, first }: { photo: Photo; first: boolean }) {
  return (
    <Box role="listitem" flex={`${p.aspect} 1 0`} minW="0" style={{ aspectRatio: p.aspect }}>
      <Box
        asChild
        className="group"
        position="relative"
        display="block"
        w="full"
        h="full"
        borderRadius={{ base: 'md', md: 'lg' }}
        overflow="hidden"
        bg="bg.muted"
        outline="none"
        containerType="inline-size"
        _focusVisible={{ outline: '2px solid', outlineColor: 'orange.focusRing', outlineOffset: '2px' }}
      >
        <ShowcaseLink path={showcasePath(p.version)} aria-label={`${p.title}: edit it in RAWtisserie`}>
          <Image
            src={p.edited}
            alt={p.title}
            w="full"
            h="full"
            objectFit="cover"
            loading="lazy"
            decoding="async"
            transition="transform 0.6s cubic-bezier(0.2, 0.8, 0.2, 1)"
            css={{ [SHOWN]: { transform: 'scale(1.035)' }, _motionReduce: { transition: 'none' } }}
          />
          <HStack
            aria-hidden
            position="absolute"
            bottom={{ base: '2', md: '3' }}
            right={{ base: '2', md: '3' }}
            gap="1.5"
            px={{ base: '2.5', md: '3' }}
            py={{ base: '1', md: '1.5' }}
            borderRadius="full"
            bg="orange.solid"
            color="orange.contrast"
            boxShadow="md"
            fontWeight="semibold"
            textStyle={{ base: 'xs', md: 'sm' }}
            whiteSpace="nowrap"
            opacity="0"
            transform="translateY(12px) scale(0.9)"
            transformOrigin="bottom right"
            transition={`opacity 0.2s, transform 0.4s ${SPRING}`}
            css={{
              [SHOWN]: { opacity: 1, transform: 'none' },
              ...(first && { [NO_HOVER]: { opacity: 1, transform: 'none' } }),
              '& .arrow': { transition: `transform 0.3s ${SPRING}` },
              [`.group:hover & .arrow`]: { transform: 'translateX(3px)' },
              [NARROW_TILE]: { '& .icon': { display: 'none' } },
            }}
          >
            <Icon size={{ base: 'xs', md: 'sm' }} className="icon">
              <SlidersHorizontal />
            </Icon>
            Edit
            <Icon size={{ base: 'xs', md: 'sm' }} className="arrow icon" css={{ [NO_HOVER]: { display: 'none' } }}>
              <ArrowRight />
            </Icon>
          </HStack>
        </ShowcaseLink>
      </Box>
    </Box>
  );
}

function Feature({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <Stack
      gap="3"
      p={{ base: '5', md: '7' }}
      borderRadius="xl"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border.muted"
    >
      <Flex boxSize="10" align="center" justify="center" borderRadius="lg" bg="orange.subtle" color="orange.fg">
        <Icon size="md">{icon}</Icon>
      </Flex>
      <Heading as="h3" fontSize={{ base: 'lg', md: 'xl' }} letterSpacing="-0.01em">
        {title}
      </Heading>
      <Text color="fg.muted" lineHeight="1.6">
        {text}
      </Text>
    </Stack>
  );
}

/** A feature beside a screenshot of it (on its left with `flip`), above it on phones. */
function Screen({
  icon,
  title,
  text,
  src,
  alt,
  flip,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  src: string;
  alt: string;
  flip?: boolean;
}) {
  return (
    <Grid
      templateColumns={{ base: '1fr', lg: flip ? '3fr 2fr' : '2fr 3fr' }}
      gap={{ base: '6', lg: '12' }}
      alignItems="center"
    >
      <Stack gap="3" order={{ lg: flip ? 2 : 1 }}>
        <Flex boxSize="10" align="center" justify="center" borderRadius="lg" bg="orange.subtle" color="orange.fg">
          <Icon size="md">{icon}</Icon>
        </Flex>
        <Heading as="h3" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em">
          {title}
        </Heading>
        <Text color="fg.muted" lineHeight="1.6">
          {text}
        </Text>
      </Stack>
      <Image
        src={src}
        alt={alt}
        // The screenshots' size, so the page doesn't move as they load.
        width={1600}
        height={915}
        loading="lazy"
        decoding="async"
        order={{ lg: flip ? 1 : 2 }}
        w="full"
        h="auto"
        borderRadius="lg"
        borderWidth="1px"
        borderColor="border.muted"
        boxShadow="lg"
      />
    </Grid>
  );
}

/** A stage of the plan: what's open now (`current`), and what comes later. */
function Step({ when, title, text, current }: { when: string; title: string; text: string; current?: boolean }) {
  return (
    <Stack
      gap="2"
      p={{ base: '5', md: '6' }}
      borderRadius="xl"
      borderWidth="1px"
      borderColor={current ? 'border.muted' : 'border.emphasized'}
      borderStyle={current ? 'solid' : 'dashed'}
      bg={current ? 'bg.panel' : 'transparent'}
    >
      <Text
        fontFamily="label"
        textStyle="xs"
        textTransform="uppercase"
        letterSpacing="wider"
        fontWeight="semibold"
        color={current ? 'orange.fg' : 'fg.subtle'}
      >
        {when}
      </Text>
      <Heading as="h3" fontSize={{ base: 'lg', md: 'xl' }} letterSpacing="-0.01em">
        {title}
      </Heading>
      <Text color="fg.muted" lineHeight="1.6">
        {text}
      </Text>
    </Stack>
  );
}

function Footer() {
  return (
    <Box as="footer" borderTopWidth="1px" borderColor="border.muted">
      <Container maxW="6xl" py="10">
        <Flex direction={{ base: 'column', md: 'row' }} gap="6" justify="space-between" align={{ md: 'center' }}>
          <HStack gap="3">
            <LogoMark size={40} variant="large" />
            <Stack gap="1">
              <Wordmark fontSize="20px" />
              <Tagline />
            </Stack>
          </HStack>
          <Stack gap="2" textStyle="sm" align={{ md: 'end' }}>
            <HStack gap="5" flexWrap="wrap">
              <ChakraLink asChild color="fg.muted">
                <Link to="/develop">Developer</Link>
              </ChakraLink>
              <ChakraLink asChild color="fg.muted">
                <Link to="/login">Log in</Link>
              </ChakraLink>
              <ChakraLink href={REPOSITORY} target="_blank" rel="noreferrer" color="fg.muted">
                GitHub
              </ChakraLink>
              <ChakraLink asChild color="fg.muted">
                <Link to="/terms">Terms</Link>
              </ChakraLink>
              <ChakraLink asChild color="fg.muted">
                <Link to="/privacy">Privacy</Link>
              </ChakraLink>
            </HStack>
            <Text color="fg.subtle">The library is in a private beta, by invitation only.</Text>
          </Stack>
        </Flex>
      </Container>
    </Box>
  );
}

/** The demo's room while its code loads. */
function DemoPlaceholder() {
  return <Box style={{ aspectRatio: SAMPLES[0]!.rawAspect }} maxH="min(72vh, 620px)" borderRadius="xl" bg="bg.muted" />;
}

/**
 * Its children once the visitor scrolls near (`root` is what scrolls): the demo starts
 * a worker and fetches the wasm module and a RAW file, which visitors who only read the
 * top shouldn't pay for.
 */
function WhenNear({ root, children }: { root: React.RefObject<HTMLElement | null>; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), {
      root: root.current,
      rootMargin: '600px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root, near]);
  return <div ref={ref}>{near ? children : <DemoPlaceholder />}</div>;
}
