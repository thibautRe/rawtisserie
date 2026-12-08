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
  GalleryHorizontalEnd,
  GitFork,
  LockKeyhole,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LogoMark, Tagline, Wordmark } from '../components/Logo.tsx';
import { useDocumentLook, useSystemLook } from '../lib/documentLook.ts';
import { showcasePath } from './handoff.ts';
import { GALLERY_ROWS, GALLERY_ROWS_NARROW, type Photo, SAMPLES } from './samples.ts';
import { ShowcaseLink } from './ShowcaseLink.tsx';

const Demo = lazy(async () => ({ default: (await import('./Demo.tsx')).Demo }));

const REPOSITORY = 'https://github.com/thibautRe/rawtisserie';

export function LandingPage() {
  // The app is dark; the landing page follows the system, as visitors' sites do.
  useDocumentLook(useSystemLook());
  const scroller = useRef<HTMLDivElement>(null);
  const demo = useRef<HTMLDivElement>(null);

  return (
    // The app's main is the window's height: the page scrolls in it.
    <Box ref={scroller} h="full" overflowY="auto" bg="bg" scrollBehavior="smooth">
      <Header />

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
            A fast photo library and a real RAW developer,{' '}
            <Box as="span" color="orange.fg">
              made for the cloud.
            </Box>
          </Heading>
          <Text textStyle={{ base: 'md', md: 'lg' }} color="fg.muted" maxW="2xl" lineHeight="1.6">
            Your RAW files live in one place and open everywhere. Scroll through thousands of photos in an instant, cull
            them at 100 %, and develop them with a scene-referred pipeline that runs right in your browser — no app to
            install, nothing to sync.
          </Text>
          <Stack direction={{ base: 'column', sm: 'row' }} gap="3" pt="2">
            <Button size="lg" colorPalette="orange" borderRadius="full" px="7" asChild>
              <Link to="/develop">
                Try the developer <ArrowRight />
              </Link>
            </Button>
            <Button
              size="lg"
              variant="outline"
              borderRadius="full"
              px="7"
              onClick={() => demo.current?.scrollIntoView({ block: 'start' })}
            >
              See it on a sample RAW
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
          Developed in RAWtisserie. Open one to see how, step by step.
        </Text>
      </Box>

      {/* ── What it is ────────────────────────────────────────────────────── */}
      <Container maxW="6xl" py={{ base: '16', md: '24' }}>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap={{ base: '4', md: '5' }}>
          <Feature
            icon={<GalleryHorizontalEnd />}
            title="A library that keeps up"
            text="One smooth grid for tens of thousands of photos. Cull in the loupe at 100 %, rate, flag and label, tag and file them into collections, and find any photo by camera, lens, date — or where it’s in focus."
          />
          <Feature
            icon={<Aperture />}
            title="A developer that respects the light"
            text="Scene-referred from the sensor to the screen: filmic tone mapping, color calibration, color balance, a contrast equalizer, glow and masks that follow edges. Algorithms from Ansel and darktable, rewritten in Rust and compiled to WebAssembly."
          />
          <Feature
            icon={<Cloud />}
            title="Made for the cloud"
            text="Originals in object storage, previews rendered on the server, every edit saved as you make it, with its whole history. Open a photo from any device, share a selection with a link, or send photos to another instance."
          />
          <Feature
            icon={<Bot />}
            title="Agents welcome"
            text="A built-in MCP server lets AI assistants help you search, curate and edit your library — and every change they make lands in the history, where you can undo it."
          />
        </SimpleGrid>
      </Container>

      {/* ── The demo ──────────────────────────────────────────────────────── */}
      <Box
        ref={demo}
        bg="bg.subtle"
        borderTopWidth="1px"
        borderBottomWidth="1px"
        borderColor="border.muted"
        scrollMarginTop="16"
      >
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
            text="It opens as a paid service: you pay for what you store, not for the software you use."
          />
        </SimpleGrid>
      </Container>

      {/* ── Privacy and self-hosting ──────────────────────────────────────── */}
      <Container maxW="6xl" py={{ base: '16', md: '24' }}>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap={{ base: '10', md: '16' }}>
          <Stack gap="3">
            <Icon size="lg" color="orange.fg">
              <ShieldCheck />
            </Icon>
            <Heading as="h2" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em">
              Your file never leaves your computer
            </Heading>
            <Text color="fg.muted" lineHeight="1.6">
              The public developer needs no account: open a RAW file from your disk and it’s decoded, developed and
              exported in the page. Nothing is uploaded unless you sign in and add it to your library.
            </Text>
            <ChakraLink asChild color="orange.fg" fontWeight="medium">
              <Link to="/develop">
                Open the developer <ArrowRight size="1em" />
              </Link>
            </ChakraLink>
          </Stack>
          <Stack gap="3">
            <Icon size="lg" color="orange.fg">
              <GitFork />
            </Icon>
            <Heading as="h2" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em">
              Open source, yours to host
            </Heading>
            <Text color="fg.muted" lineHeight="1.6">
              RAWtisserie is free software under the AGPL. Run your own instance with Docker Compose: PostgreSQL, and
              your disk or any S3-compatible storage for the originals.
            </Text>
            <ChakraLink href={REPOSITORY} target="_blank" rel="noreferrer" color="orange.fg" fontWeight="medium">
              The code on GitHub <ArrowRight size="1em" />
            </ChakraLink>
          </Stack>
        </SimpleGrid>
      </Container>

      <Footer />
    </Box>
  );
}

function Header() {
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
              <Wordmark fontSize="18px" />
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
      {set.map((row) => (
        <Flex key={row.map((p) => p.id).join()} gap={{ base: '2', md: '3' }} role="list">
          {row.map((p) => (
            <ShowcaseTile key={p.id} photo={p} />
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
/** Without a pointer that hovers (phones), the call to action stays, compact. */
const NO_HOVER = '@media (hover: none)';
/** A little past where it lands, then back: things snap in. */
const SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

/** A crop mark in each corner, which closes in on the photo: the developer's frame. */
const CORNERS = [
  { top: '0', left: '0', borderTopWidth: '3px', borderLeftWidth: '3px', from: 'translate(-10px, -10px)' },
  { top: '0', right: '0', borderTopWidth: '3px', borderRightWidth: '3px', from: 'translate(10px, -10px)' },
  { bottom: '0', left: '0', borderBottomWidth: '3px', borderLeftWidth: '3px', from: 'translate(-10px, 10px)' },
  { bottom: '0', right: '0', borderBottomWidth: '3px', borderRightWidth: '3px', from: 'translate(10px, 10px)' },
] as const;

/**
 * A photo of the gallery, which opens in the developer (its version in the showcase's
 * share, with its whole history). Hovered, crop marks snap onto it and a solid call to
 * action pops up: nothing dims or tints the photo itself.
 */
function ShowcaseTile({ photo: p }: { photo: Photo }) {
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
          <Box aria-hidden position="absolute" inset={{ base: '2', md: '3' }} pointerEvents="none">
            {CORNERS.map(({ from, ...place }) => (
              <Box
                key={from}
                position="absolute"
                boxSize={{ base: '4', md: '6' }}
                borderColor="white"
                filter="drop-shadow(0 1px 2px rgb(0 0 0 / 0.45))"
                opacity="0"
                transform={from}
                transition={`opacity 0.2s, transform 0.35s ${SPRING}`}
                css={{ [SHOWN]: { opacity: 1, transform: 'none' }, [NO_HOVER]: { display: 'none' } }}
                {...place}
              />
            ))}
          </Box>
          <HStack
            aria-hidden
            position="absolute"
            bottom={{ base: '2', md: '5' }}
            left={{ base: 'auto', md: '5' }}
            right={{ base: '2', md: 'auto' }}
            gap="1.5"
            px={{ base: '2.5', md: '3.5' }}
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
            transformOrigin="bottom left"
            transition={`opacity 0.2s, transform 0.4s ${SPRING}`}
            css={{
              [SHOWN]: { opacity: 1, transform: 'none' },
              [NO_HOVER]: { opacity: 1, transform: 'none' },
              '& .arrow': { transition: `transform 0.3s ${SPRING}` },
              [`.group:hover & .arrow`]: { transform: 'translateX(3px)' },
            }}
          >
            <Icon size={{ base: 'xs', md: 'sm' }}>
              <SlidersHorizontal />
            </Icon>
            <Box as="span" css={{ [NO_HOVER]: { display: 'none' } }}>
              Edit in RAWtisserie
            </Box>
            <Box as="span" display="none" css={{ [NO_HOVER]: { display: 'inline' } }}>
              Edit
            </Box>
            <Icon size={{ base: 'xs', md: 'sm' }} className="arrow" css={{ [NO_HOVER]: { display: 'none' } }}>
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
