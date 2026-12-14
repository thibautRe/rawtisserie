/**
 * The landing page (roadmap M9): what signed-out visitors see at `/` where the instance
 * shows it (`LANDING_PAGE`, `HomePage`). What RAWtisserie is, the library's photos, the
 * real developer on one of them (a still, opening the showcase's developer: the visitor
 * waits for nothing until they ask), its three promises (safe, fast, serious processing),
 * sharing and agents, the plan, who makes it, and an FAQ. Roomier than the app (a page to
 * read, not a tool), in the app's fonts and colours.
 */
import {
  Box,
  Button,
  Center,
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
  Command,
  ExternalLink,
  FolderOpen,
  Laptop,
  LockKeyhole,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Users,
  Zap,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { LogoMark, Tagline, Wordmark } from '../components/Logo.tsx';
import { useMe } from '../api/hooks.ts';
import { useDocumentLook, useEntryLook } from '../lib/documentLook.ts';
import { useHomePath } from '../lib/homePath.ts';
import { PHOTO_ACCEPT } from '../lib/format.ts';
import { APP_TITLE, HEADLINE, INVITATION_FORM, LANDING_TITLE, SUBHEAD } from './copy.ts';
import { pickFile, showcasePath } from './handoff.ts';
// Screenshots of rawtisserie.com, signed in: the library at
// https://rawtisserie.com/?tag=Socials&selected=052225a6-9c60-41ce-b8ed-09a44b2c2e06 and the
// developer at https://rawtisserie.com/versions/052225a6-9c60-41ce-b8ed-09a44b2c2e06/develop
// (a Retina capture of the whole window, 3024 px wide, resized to 1600 and encoded as AVIF).
// `node scripts/app-screenshots.mjs` takes them again, and the README's.
import developerScreen from './screens/developer.avif';
import libraryScreen from './screens/library.avif';
// And signed out, through the showcase's share: the developer as a visitor opens it, the
// spotlight, and both on a phone. `node scripts/landing-screenshots.mjs` takes them again.
import liveScreen from './screens/developer-live.avif';
import phoneDeveloperScreen from './screens/phone-developer.avif';
import phoneLibraryScreen from './screens/phone-library.avif';
import spotlightScreen from './screens/spotlight.avif';
import { GALLERY_ROWS, GALLERY_ROWS_NARROW, type Photo, SAMPLES } from './samples.ts';
import { ShowcaseLink } from './ShowcaseLink.tsx';
import { VERSIONS } from './showcase.ts';

const REPOSITORY = 'https://github.com/thibautRe/rawtisserie';
/** The FAQ's anchor, which the Safe section and the footer link to. */
const FAQ = 'faq';

export function LandingPage() {
  // The app is dark; the landing page follows the system, as visitors' sites do.
  useDocumentLook(useEntryLook());
  useEffect(() => {
    document.title = LANDING_TITLE;
    return () => void (document.title = APP_TITLE);
  }, []);
  const scroller = useRef<HTMLDivElement>(null);
  /** The FAQ, scrolled to inside the page's own scroller (the address keeps no hash: the router owns it). */
  const toFaq = () => scroller.current?.querySelector(`#${FAQ}`)?.scrollIntoView({ behavior: 'smooth' });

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
            {SUBHEAD}
          </Text>
          <Stack direction={{ base: 'column', sm: 'row' }} gap="3" pt="2">
            <Button size="lg" colorPalette="orange" borderRadius="full" px="7" asChild>
              <Link to="/develop">
                Develop a photo <ArrowRight />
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
            <Text>
              The developer is free for everyone, with no account. The cloud library is in private beta, by invitation.
            </Text>
          </HStack>
        </Stack>
      </Container>

      {/* ── The library's photos, developed as the page scrolls ────────────── */}
      <Gallery scroller={scroller} />

      {/* ── The real developer ────────────────────────────────────────────── */}
      <Container maxW="6xl" pt={{ base: '16', md: '24' }}>
        <SectionHeading
          title="The real developer, no download needed"
          text="Don’t just watch a demo video: use the developer right now, on a sample RAW file. Or open one of your own. Nothing leaves your computer."
        />
        <LiveDeveloper />
      </Container>

      <Container maxW="6xl" py={{ base: '16', md: '24' }}>
        <Stack gap={{ base: '16', md: '24' }}>
          {/* ── Safe ──────────────────────────────────────────────────────── */}
          <Screen
            icon={<ShieldCheck />}
            title="Your photos are safe here"
            text="Your original files are never changed: every edit is a recipe beside them, with its whole history, so you can step back to any point. They’re stored with OVHcloud in France, under European law, with an archive kept elsewhere. You never manage updates either, and there’s no “back up first!” before an upgrade: you always have the latest version, and the project takes full ownership of every update. And you can leave whenever you want: move your whole library, edits and all, to another instance, including one you run yourself, on your own computer or server."
            src={libraryScreen}
            alt="The library: filters on the left, the grid of photos, the selected photo’s details on the right"
          >
            <ChakraLink as="button" onClick={toFaq} color="orange.fg" fontWeight="medium" alignSelf="start">
              How we keep your photos safe <ArrowRight size="1em" />
            </ChakraLink>
          </Screen>

          {/* ── Fast ──────────────────────────────────────────────────────── */}
          <Stack gap={{ base: '8', md: '10' }}>
            <SectionHeading
              icon={<Zap />}
              title="Fast, wherever you are"
              text="Your library is wherever you are, and it doesn’t make you wait."
            />
            <Grid templateColumns={{ base: '1fr', lg: '3fr 2fr' }} gap={{ base: '8', lg: '12' }} alignItems="center">
              <Stack gap={{ base: '6', md: '8' }}>
                <SimpleGrid columns={{ base: 1, sm: 2 }} gap={{ base: '6', md: '8' }}>
                  <Point
                    icon={<Zap />}
                    title="Fast mode"
                    text="A RAW file opens from a light copy of a few MB in about 3 seconds, even on a phone connection. The full file follows when you need it."
                  />
                  <Point
                    icon={<Smartphone />}
                    title="On your phone"
                    text="Browse, cull and develop from your phone, with layouts made for it: not a shrunken desktop, and not a watered-down version of the desktop experience."
                  />
                  <Point
                    icon={<Laptop />}
                    title="On your own computer, too"
                    text="On a poor connection, like airport wifi, run RAWtisserie locally: import your SD card, cull and develop, then push the result to the cloud when you’re back online."
                  />
                  <Point
                    icon={<Search />}
                    title="Find anything"
                    text="Search by what’s in a photo (“red boat at sunset”), by camera, lens or date, or by where it’s in focus."
                  />
                </SimpleGrid>
                <TryOnPhone />
              </Stack>
              <Phones />
            </Grid>
          </Stack>
          <Screen
            icon={<Command />}
            title="Every control, one keystroke away"
            text="On a computer, press ⌘K in the developer and type: any slider, preset or style comes up, and the panel opens right at it. No hunting through modules."
            src={spotlightScreen}
            alt="The spotlight in the developer: “sat” typed, the saturation sliders of every module listed under it"
            width={1024}
            height={1040}
            narrow
            flip
          />

          {/* ── Serious processing ────────────────────────────────────────── */}
          <Screen
            icon={<Aperture />}
            title="Serious processing, easy to start"
            text="The developer works on the light itself, from the sensor to the screen. Its processing comes from Ansel and darktable, ported module by module, alongside modules of its own: filmic tone mapping, colour calibration and colour balance, raw denoise, lens correction, and masks that follow edges. Every photo starts auto-toned, and early users who aren’t professionals found it easy to pick up. When you want more, nothing is hidden or simplified."
            src={developerScreen}
            alt="The developer: the scopes and the history on the left, the photo in the middle, color balance’s controls on the right"
          />
        </Stack>
      </Container>

      {/* ── Sharing and agents ────────────────────────────────────────────── */}
      <Container maxW="6xl" pb={{ base: '16', md: '24' }}>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap={{ base: '4', md: '5' }}>
          <Feature
            icon={<Users />}
            title="Share with the people that matter"
            text="Share 1 or a billion pictures with a link: a selection, a collection or a search. You control how other people see your shared photos, and whether they can download the originals."
          />
          <Feature
            icon={<Bot />}
            title="Let an assistant do the chores, safely"
            text="Connect Claude or another AI assistant to your library through the built-in MCP connector. Ask it to tag a trip by place, cull the blurry shots, or try a new look on a copy. It works through the same safeguards as you: every edit lands in the history, where you can undo it. Photos it deletes go to the trash, and only you can empty it. Your originals are never changed."
          />
        </SimpleGrid>
      </Container>

      {/* ── Where it's going: what's open now, and what comes next ───────── */}
      <Box bg="bg.subtle" borderTopWidth="1px" borderBottomWidth="1px" borderColor="border.muted">
        <Container maxW="6xl" py={{ base: '16', md: '24' }}>
          <SectionHeading
            title="Open now, and what comes next"
            text="The developer is here for everyone, today. The cloud library is being tested in a private beta before it opens."
          />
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
              text="Storage, fast mode, culling, sharing and agents, tested by invitation while it’s polished."
              current
            />
            <Step
              when="Next · paid"
              title="The library, for everyone"
              text="You pay for what you store, not for features or per seat. Heavier processing in the cloud, like denoising in the background, comes with the storage plans."
            />
          </SimpleGrid>
        </Container>
      </Box>

      {/* ── Who makes it ──────────────────────────────────────────────────── */}
      <Container maxW="6xl" py={{ base: '16', md: '24' }}>
        <Stack gap="4" maxW="3xl">
          <Heading as="h2" fontSize={{ base: '2xl', md: '3xl' }} letterSpacing="-0.02em" lineHeight="1.15">
            Who’s behind it
          </Heading>
          <Text color="fg.muted" textStyle={{ base: 'md', md: 'lg' }} lineHeight="1.7">
            This project is driven by Thibaut, a photographer and software engineer who wanted his loved ones to see his
            photo collection in full resolution with zero setup, and a way to reach and edit his whole archive without
            carrying hard drives around, or worrying about backing them up somewhere else.
          </Text>
        </Stack>
      </Container>

      {/* ── FAQ ───────────────────────────────────────────────────────────── */}
      <Box id={FAQ} scrollMarginTop="14" borderTopWidth="1px" borderColor="border.muted">
        <Container maxW="6xl" py={{ base: '16', md: '24' }}>
          <SectionHeading title="Questions" />
          <SimpleGrid columns={{ base: 1, md: 2 }} columnGap="12" rowGap={{ base: '8', md: '10' }}>
            {QUESTIONS.map(({ question, answer }) => (
              <Stack key={question} gap="2">
                <Heading as="h3" fontSize={{ base: 'md', md: 'lg' }} letterSpacing="-0.01em">
                  {question}
                </Heading>
                <Text color="fg.muted" lineHeight="1.6">
                  {answer}
                </Text>
              </Stack>
            ))}
          </SimpleGrid>
        </Container>
      </Box>

      <Footer onFaq={toFaq} />
    </Box>
  );
}

/** The FAQ: safety first. Every answer says what rawtisserie.com does today. */
const QUESTIONS: readonly { question: string; answer: ReactNode }[] = [
  {
    question: 'How safe are my photos?',
    answer:
      'Your originals are stored with OVHcloud in Gravelines, France. Each one is also copied within minutes to an archive in Paris, in another region, which the server itself can’t write to or delete from. The database, with your edits, tags and collections, is backed up and copied to Paris too.',
  },
  {
    question: 'What if OVH catches fire again?',
    answer:
      'Your photos would come back. The archive in Paris is a long way from Gravelines, and the server can’t write to it or delete from it. If the Gravelines data centre were lost, your photos, and your edits up to the last day, would come back from Paris.',
  },
  {
    question: 'Why should I trust you with them?',
    answer:
      'Because mine are there too. I built RAWtisserie for my own photos, and my most important memories live in it. Keeping them safe isn’t a line in a policy for me: it’s the reason the project exists.',
  },
  {
    question: 'Are my original files ever changed?',
    answer:
      'Never. Edits are recipes kept beside the original, with their whole history. You can always go back to the file as your camera wrote it.',
  },
  { question: 'Are my photos used to train AI?', answer: 'No.' },
  {
    question: 'Which cameras are supported?',
    answer: (
      <>
        RAW files from most cameras, Fujifilm X-Trans included, through the open-source rawler decoder: that’s where
        RAWtisserie shines. JPEG, PNG, TIFF and WebP files open too. To check yours,{' '}
        <ChakraLink asChild color="orange.fg">
          <Link to="/develop">open one of your RAW files in the developer</Link>
        </ChakraLink>
        : it runs in your browser, with no account.
      </>
    ),
  },
  {
    question: 'Do I have to upload huge RAW files over my connection?',
    answer:
      'Once, at import, and uploads resume if they’re interrupted. After that, fast mode opens a light copy of a few MB in about 3 seconds, from any device. The full file is fetched only when you need it, for exports or raw denoise.',
  },
  {
    question: 'Can I leave, and take everything with me?',
    answer:
      'Yes. Move your whole library, with all your tags, edits and history, to another RAWtisserie instance, including one you run yourself. RAWtisserie is open source under the AGPL.',
  },
  {
    question: 'I edit in darktable or Ansel. Can I bring my edits?',
    answer:
      'Your darktable and Ansel sidecars are read at import, and their edits come along as a starting point. Each photo gets a report of the modules that came along, fully or approximately, and of those that were dropped. The programs differ, so it’s never the exact same image.',
  },
  {
    question: 'Is it safe to let an AI assistant into my library?',
    answer:
      'It goes through the same safeguards as you. Every edit lands in the history, where you can undo it. Deleted photos go to the trash, labelled with the assistant’s name, and only you can empty it. Originals are never changed. You can disconnect it at any time from Settings.',
  },
  {
    question: 'How much will it cost?',
    answer:
      'The developer is free. The library will be priced by the storage you use, not by features or seats. Prices aren’t set yet: beta testers will hear first.',
  },
  {
    question: 'Does it work offline?',
    answer:
      'Yes, if you run RAWtisserie on your own computer. On a poor connection, like airport wifi, run it locally: import your SD card, cull and develop your photos, then push the result to the cloud when you’re back online.',
  },
];

/** A section's title and lead, above what it shows. */
function SectionHeading({ icon, title, text }: { icon?: ReactNode; title: string; text?: string }) {
  return (
    <Stack gap="3" mb={{ base: '6', md: '8' }} maxW="2xl">
      {icon && <IconTile>{icon}</IconTile>}
      <Heading as="h2" fontSize={{ base: '2xl', md: '4xl' }} letterSpacing="-0.02em" lineHeight="1.15">
        {title}
      </Heading>
      {text && (
        <Text color="fg.muted" lineHeight="1.6">
          {text}
        </Text>
      )}
    </Stack>
  );
}

function IconTile({ children }: { children: ReactNode }) {
  return (
    <Flex boxSize="10" align="center" justify="center" borderRadius="lg" bg="orange.subtle" color="orange.fg">
      <Icon size="md">{children}</Icon>
    </Flex>
  );
}

/** One of a section's points: an icon, a few words and a sentence or two. */
function Point({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <Stack gap="2">
      <HStack gap="2" color="orange.fg">
        <Icon size="sm">{icon}</Icon>
        <Heading as="h3" fontSize="md" color="fg">
          {title}
        </Heading>
      </HStack>
      <Text color="fg.muted" textStyle="sm" lineHeight="1.6">
        {text}
      </Text>
    </Stack>
  );
}

/**
 * Fast mode, felt rather than told: the gallery's photos open in fast mode, so the
 * call-out sends phones there (and a computer to the first photo, which opens the same).
 */
function TryOnPhone() {
  return (
    <HStack
      gap="4"
      align="start"
      p={{ base: '4', md: '5' }}
      borderRadius="xl"
      borderWidth="1px"
      borderColor="orange.muted"
      bg="orange.subtle/40"
    >
      <Icon size="lg" color="orange.fg" mt="0.5" flexShrink={0}>
        <Smartphone />
      </Icon>
      <Stack gap="2">
        <Heading as="h3" fontSize="md">
          <OnPhone yes="Try it now" no="Try it on your phone" />
        </Heading>
        <Text color="fg.muted" textStyle="sm" lineHeight="1.6">
          <OnPhone yes="You’re on one: tap" no="Open rawtisserie.com on your phone, on mobile data, and tap" /> any
          photo of the gallery above. Its RAW file opens in the developer, with its whole edit, in seconds. No account,
          no app to install.
        </Text>
        <ChakraLink asChild color="orange.fg" fontWeight="medium" textStyle="sm" alignSelf="start">
          <ShowcaseLink path={showcasePath(VERSIONS.stockholm)}>
            <OnPhone yes="Open one" no="Or open one here" /> <ArrowRight size="1em" />
          </ShowcaseLink>
        </ChakraLink>
      </Stack>
    </HStack>
  );
}

/** One text or the other, by the screen's width (the page's phone layout below `md`). */
function OnPhone({ yes, no }: { yes: string; no: string }) {
  return (
    <>
      <Box as="span" display={{ base: 'inline', md: 'none' }}>
        {yes}
      </Box>
      <Box as="span" display={{ base: 'none', md: 'inline' }}>
        {no}
      </Box>
    </>
  );
}

/** The library and the developer on a phone, side by side, the developer a little lower. */
function Phones() {
  const phone = (src: string, alt: string, offset: string) => (
    <Image
      src={src}
      alt={alt}
      // The screenshots' size (390 × 844 at 2×), so the page doesn't move as they load.
      width={780}
      height={1688}
      loading="lazy"
      decoding="async"
      w="full"
      h="auto"
      mt={offset}
      borderRadius="2xl"
      borderWidth="1px"
      borderColor="border.emphasized"
      boxShadow="lg"
    />
  );
  return (
    <SimpleGrid columns={2} gap={{ base: '3', md: '4' }} maxW={{ base: 'sm', lg: 'none' }} mx="auto" w="full">
      {phone(phoneLibraryScreen, 'A shared library on a phone: two photos a row', '0')}
      {phone(phoneDeveloperScreen, 'The developer on a phone: the photo above its modules', '10')}
    </SimpleGrid>
  );
}

/**
 * The real developer, as a still: the showcase's first sample as a visitor opens it. It
 * opens there, in the app (`showcasePath`), the whole developer with the photo's history;
 * a file of one's own opens in the public developer, without leaving the browser.
 */
function LiveDeveloper() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const sample = SAMPLES[0]!;
  return (
    <Stack gap="4">
      <Box
        asChild
        className="group"
        position="relative"
        display="block"
        borderRadius="xl"
        overflow="hidden"
        borderWidth="1px"
        borderColor="border.muted"
        boxShadow="xl"
        outline="none"
        _focusVisible={{ outline: '2px solid', outlineColor: 'orange.focusRing', outlineOffset: '3px' }}
      >
        <ShowcaseLink path={showcasePath(sample.version)} aria-label={`Open the developer on ${sample.title}`}>
          <Image
            src={liveScreen}
            alt=""
            width={1600}
            height={915}
            loading="lazy"
            decoding="async"
            w="full"
            h="auto"
            transition="filter 0.3s"
            css={{ '.group:is(:hover, :focus-visible) &': { filter: 'brightness(0.75)' } }}
          />
          <Center position="absolute" inset="0">
            <HStack
              gap="2"
              px={{ base: '5', md: '7' }}
              py={{ base: '2.5', md: '3.5' }}
              borderRadius="full"
              bg="orange.solid"
              color="orange.contrast"
              boxShadow="lg"
              fontWeight="semibold"
              textStyle={{ base: 'md', md: 'lg' }}
              transition="transform 0.2s"
              css={{ '.group:hover &': { transform: 'scale(1.05)' } }}
            >
              <Icon size={{ base: 'sm', md: 'md' }}>
                <SlidersHorizontal />
              </Icon>
              Start developing
            </HStack>
          </Center>
        </ShowcaseLink>
      </Box>
      <Stack direction={{ base: 'column', sm: 'row' }} gap={{ base: '2', sm: '4' }} align={{ sm: 'center' }}>
        <Button variant="outline" borderRadius="full" onClick={() => input.current?.click()} alignSelf="start">
          <FolderOpen /> Open your own RAW file
        </Button>
        <Text color="fg.muted" textStyle="sm">
          It opens in your browser: nothing is uploaded, and no account is needed.
        </Text>
      </Stack>
      <input
        ref={input}
        type="file"
        accept={PHOTO_ACCEPT}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          pickFile(file);
          void navigate('/develop');
        }}
      />
    </Stack>
  );
}

/** How far the page scrolls before the header's tagline goes. */
const TAGLINE_UNTIL = 50;

function Header({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  // At the top of the page, the tagline under the name.
  const [top, setTop] = useState(true);
  // Signed in (`/home`), the library rather than signing in.
  const { data: me } = useMe();
  const home = useHomePath();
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
            <Link to={home} aria-label="RAWtisserie">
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
            <Button size="sm" variant="outline" borderRadius="full" px="4" asChild>
              {me ? <Link to="/">Your library</Link> : <Link to="/login">Log in</Link>}
            </Button>
          </HStack>
        </Flex>
      </Container>
    </Box>
  );
}

/** Where the gallery is pinned, under the header (3.5rem) with a little room. */
const PIN_TOP = 72;
/** How far the page scrolls with the gallery pinned, as a share of the window's height. */
const PIN_FOR = 0.6;
/** How far up the window the gallery's top is when it starts to develop, as a share of its height. */
const DEVELOP_FROM = 0.45;
/** Without motion: no pin, no wipe, the edits. */
const STILL = '@media (prefers-reduced-motion: reduce)';

/**
 * The edits, in rows that each fill the width at one height (each photo's width grows
 * with its aspect): `GALLERY_ROWS` on wide screens, `GALLERY_ROWS_NARROW` on phones. The
 * other set is hidden, and its images (lazy) aren't fetched.
 *
 * They start as shot (`Photo.before`) and develop as the page scrolls: a line sweeps
 * across, the edits on its left. The gallery is pinned under the header meanwhile (it
 * fits the window: its width is capped by the window's height). The photos as shot are a
 * layer over the edits that the pointer goes through, clipped from the left, so the
 * edits' links and calls to action are always there. The scroll sets `--wipe` on the
 * element itself: nothing renders as it moves.
 */
function Gallery({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  // The whole of it, pinned part and room: its top keeps moving while the gallery is pinned.
  const outer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    const box = outer.current;
    if (!el || !box || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    const follow = () => {
      frame = 0;
      const top = box.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const from = PIN_TOP + DEVELOP_FROM * el.clientHeight;
      const span = from - PIN_TOP + PIN_FOR * el.clientHeight;
      const done = Math.min(1, Math.max(0, (from - top) / span));
      box.style.setProperty('--wipe', `${(done * 100).toFixed(2)}%`);
      box.dataset.developed = done >= 1 ? 'true' : done > 0 ? 'partly' : 'false';
    };
    const onScroll = () => void (frame ||= requestAnimationFrame(follow));
    follow();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [scroller]);

  const rows = (set: readonly (readonly Photo[])[], display: { base: string; md: string }, asShot?: boolean) => (
    <Stack gap={{ base: '2', md: '3' }} display={display}>
      {set.map((row, r) => (
        <Flex key={row.map((p) => p.id).join()} gap={{ base: '2', md: '3' }} role={asShot ? undefined : 'list'}>
          {row.map((p, i) =>
            asShot ? (
              <Box
                key={p.id}
                flex={`${p.aspect} 1 0`}
                minW="0"
                style={{ aspectRatio: p.aspect }}
                borderRadius={{ base: 'md', md: 'lg' }}
                overflow="hidden"
                bg="bg.muted"
              >
                <Image src={p.before} alt="" w="full" h="full" objectFit="cover" loading="lazy" decoding="async" />
              </Box>
            ) : (
              <ShowcaseTile key={p.id} photo={p} first={r === 0 && i === 0} />
            ),
          )}
        </Flex>
      ))}
    </Stack>
  );
  const label = (text: string, side: 'left' | 'right') => (
    <Box
      aria-hidden
      position="absolute"
      top={{ base: '2', md: '3' }}
      {...{ [side]: { base: '2', md: '3' } }}
      px="2.5"
      py="1"
      borderRadius="full"
      bg="blackAlpha.600"
      color="white"
      backdropFilter="blur(6px)"
      fontFamily="label"
      textStyle="2xs"
      textTransform="uppercase"
      letterSpacing="wider"
      fontWeight="semibold"
      pointerEvents="none"
      transition="opacity 0.3s"
      css={{
        [`[data-developed="${side === 'left' ? 'false' : 'true'}"] &`]: { opacity: 0 },
        [STILL]: { display: 'none' },
      }}
    >
      {text}
    </Box>
  );

  return (
    <Box
      ref={outer}
      data-developed="false"
      css={{ '--wipe': '0%', [STILL]: { '& [data-pin-room]': { display: 'none' } } }}
    >
      <Box
        position="sticky"
        top={`${PIN_TOP}px`}
        px={{ base: '4', md: '8' }}
        mx="auto"
        // Its height follows its width: capped so that it fits the window, pinned.
        maxW={{ base: 'min(100%, calc((100svh - 120px) / 1.45))', md: 'min(1600px, calc((100svh - 130px) * 2.45))' }}
        css={{ [STILL]: { position: 'static' } }}
      >
        <Box role="group" aria-label="Photos developed in RAWtisserie" position="relative">
          {rows(GALLERY_ROWS, { base: 'none', md: 'flex' })}
          {rows(GALLERY_ROWS_NARROW, { base: 'flex', md: 'none' })}
          {/* The photos as shot, over the edits, clipped from the left as they develop. */}
          <Box
            aria-hidden
            position="absolute"
            inset="0"
            pointerEvents="none"
            css={{ clipPath: 'inset(0 0 0 var(--wipe))', [STILL]: { display: 'none' } }}
          >
            {rows(GALLERY_ROWS, { base: 'none', md: 'flex' }, true)}
            {rows(GALLERY_ROWS_NARROW, { base: 'flex', md: 'none' }, true)}
          </Box>
          {/* The line, where they develop. */}
          <Box
            aria-hidden
            position="absolute"
            top={{ base: '-2', md: '-3' }}
            bottom={{ base: '-2', md: '-3' }}
            left="var(--wipe)"
            w="2px"
            ms="-1px"
            bg="orange.solid"
            boxShadow="0 0 12px rgba(0, 0, 0, 0.35)"
            pointerEvents="none"
            transition="opacity 0.3s"
            css={{
              '[data-developed="false"] &, [data-developed="true"] &': { opacity: 0 },
              [STILL]: { display: 'none' },
            }}
          />
          {label('Developed', 'left')}
          {label('As shot', 'right')}
        </Box>
        <Text textAlign="center" textStyle="xs" color="fg.subtle" mt="3">
          <Box as="span" css={{ [STILL]: { display: 'none' } }}>
            As shot, then developed in RAWtisserie as you scroll.{' '}
          </Box>
          Open one to see every step of its edit.
        </Text>
      </Box>
      {/* The room the page scrolls through with the gallery pinned. */}
      <Box data-pin-room h={`${PIN_FOR * 100}svh`} />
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

function Feature({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <Stack
      gap="3"
      p={{ base: '5', md: '7' }}
      borderRadius="xl"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border.muted"
    >
      <IconTile>{icon}</IconTile>
      <Heading as="h2" fontSize={{ base: 'lg', md: 'xl' }} letterSpacing="-0.01em">
        {title}
      </Heading>
      <Text color="fg.muted" lineHeight="1.6">
        {text}
      </Text>
    </Stack>
  );
}

/**
 * A feature beside a screenshot of it (on its left with `flip`), above it on phones.
 * `width` × `height`: the screenshot's size (a window's by default). `narrow`: a crop,
 * given less of the row. `children`: under the text.
 */
function Screen({
  icon,
  title,
  text,
  src,
  alt,
  width = 1600,
  height = 915,
  narrow,
  flip,
  children,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  src: string;
  alt: string;
  width?: number;
  height?: number;
  narrow?: boolean;
  flip?: boolean;
  children?: ReactNode;
}) {
  const [text_, image] = narrow ? ['3fr', '2fr'] : ['2fr', '3fr'];
  return (
    <Grid
      templateColumns={{ base: '1fr', lg: flip ? `${image} ${text_}` : `${text_} ${image}` }}
      gap={{ base: '6', lg: '12' }}
      alignItems="center"
    >
      <Stack gap="3" order={{ lg: flip ? 2 : 1 }}>
        <IconTile>{icon}</IconTile>
        <Heading as="h2" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em">
          {title}
        </Heading>
        <Text color="fg.muted" lineHeight="1.6">
          {text}
        </Text>
        {children}
      </Stack>
      <Image
        src={src}
        alt={alt}
        // The screenshot's size, so the page doesn't move as it loads.
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        order={{ lg: flip ? 1 : 2 }}
        w="full"
        maxW={narrow ? { base: 'md', lg: 'none' } : undefined}
        mx="auto"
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

function Footer({ onFaq }: { onFaq: () => void }) {
  return (
    <Box as="footer" borderTopWidth="1px" borderColor="border.muted">
      <Container maxW="6xl" py="10">
        <Flex direction={{ base: 'column', md: 'row' }} gap="6" justify="space-between" align={{ md: 'center' }}>
          <HStack gap="3">
            <LogoMark size={40} />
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
              <ChakraLink as="button" onClick={onFaq} color="fg.muted">
                FAQ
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
          </Stack>
        </Flex>
      </Container>
    </Box>
  );
}
