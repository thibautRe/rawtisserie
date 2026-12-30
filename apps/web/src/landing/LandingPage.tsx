/**
 * The landing page (roadmap M9): what signed-out visitors see at `/` where the instance
 * shows it (`LANDING_PAGE`, `HomePage`). One argument, told in one layout: what
 * RAWtisserie is (decentralised, in the browser, on the GPU), the library's photos
 * developing as the page scrolls, the developer itself on a sample RAW file (`Demo`,
 * with each frame's time), then why: native speed without an install, "Decentrawhat?"
 * (instances, and moving between them), everywhere, serious processing, safety, sharing
 * and agents, the plan, who makes it, and an FAQ.
 *
 * Every section is a `Section` (a label, a heading, a lead, and what it shows beside or
 * under them) and lists are `Points`: a new section uses them rather than a layout of
 * its own. Roomier than the app (a page to read, not a tool), in the app's fonts and colours.
 */
import {
  Accordion,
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
  ArrowDown,
  Focus,
  Zap,
  Frame,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Bot,
  Cloud,
  ExternalLink,
  Laptop,
  LockKeyhole,
  Server,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LogoMark, Tagline, Wordmark } from '../components/Logo.tsx';
import { useMe } from '../api/hooks.ts';
import { useDocumentLook, useEntryLook } from '../lib/documentLook.ts';
import { useHomePath } from '../lib/homePath.ts';
import { APP_TITLE, HEADLINE, INVITATION_FORM, LANDING_TITLE, SUBHEAD } from './copy.ts';
import { showcasePath } from './handoff.ts';
// Screenshots of rawtisserie.com, signed in: the library at
// https://rawtisserie.com/?tag=Socials&selected=052225a6-9c60-41ce-b8ed-09a44b2c2e06 and the
// developer at https://rawtisserie.com/versions/052225a6-9c60-41ce-b8ed-09a44b2c2e06/develop,
// on a 14" window and on a phone. `node scripts/app-screenshots.mjs` takes them again.
import developerScreen from './screens/developer.avif';
import libraryScreen from './screens/library.avif';
import phoneDeveloperScreen from './screens/phone-developer.avif';
import phoneLibraryScreen from './screens/phone-library.avif';
import { GALLERY_ROWS, GALLERY_ROWS_NARROW, type Photo, SAMPLES } from './samples.ts';
import { ShowcaseLink } from './ShowcaseLink.tsx';
import { MODULE_SHOWS } from './moduleShows.ts';
import { SPEED_KEYS, type SpeedCode, keyLabel, useSpeedLayout } from './speedKeys.ts';

const Demo = lazy(async () => ({ default: (await import('./Demo.tsx')).Demo }));

const REPOSITORY = 'https://github.com/thibautRe/rawtisserie';
/** The FAQ's anchor, which the Safe section and the footer link to. */
const FAQ = 'faq';
/** The demo's section, which Speed edit's sends visitors back to. */
const TRY = 'try';
/** Speed edit needs a keyboard and a mouse: what says so is hidden elsewhere. */
const TOUCH_ONLY = '@media not ((hover: hover) and (pointer: fine))';

export function LandingPage() {
  // The app is dark; the landing page follows the system, as visitors' sites do.
  useDocumentLook(useEntryLook());
  useEffect(() => {
    document.title = LANDING_TITLE;
    return () => void (document.title = APP_TITLE);
  }, []);
  const scroller = useRef<HTMLDivElement>(null);
  /** A section, scrolled to inside the page's own scroller (the address keeps no hash: the router owns it). */
  const scrollTo = (id: string) => scroller.current?.querySelector(`#${id}`)?.scrollIntoView({ behavior: 'smooth' });
  // The FAQ's open questions; a link to one opens it.
  const [openFaq, setOpenFaq] = useState<string[]>([]);
  const toFaq = () => scrollTo(FAQ);
  const toQuestion = (id: string) => {
    setOpenFaq((open) => (open.includes(id) ? open : [...open, id]));
    // Once it's open: where it is then.
    requestAnimationFrame(() =>
      scroller.current?.querySelector(`[data-faq="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );
  };
  // Speed edit's keys, as the visitor's keyboard labels them (`speedKeys.ts`).
  const [speedLayout] = useSpeedLayout();
  const key = (code: SpeedCode) => keyLabel(code, speedLayout);

  return (
    // The app's main is the window's height: the page scrolls in it.
    <Box ref={scroller} h="full" overflowY="auto" bg="bg" scrollBehavior="smooth">
      <Header scroller={scroller} />

      {/* ── Hero ───────────────────────────────────────────────────────────── */}
      <Container maxW="6xl" pt={{ base: '10', md: '20' }} pb={{ base: '8', md: '12' }}>
        <Stack gap={{ base: '5', md: '6' }} maxW="3xl">
          <Eyebrow>RAW developer · Photo library</Eyebrow>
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

      {/* ── The developer, in the page ────────────────────────────────────── */}
      <Section
        id={TRY}
        eyebrow="Try it"
        title="Develop a RAW file, right here"
        lead="A sample RAW file, developed in this page by RAWtisserie’s own pipeline, on your graphics card."
      >
        <WhenNear root={scroller}>
          <Suspense fallback={<DemoPlaceholder />}>
            <Demo />
          </Suspense>
        </WhenNear>
      </Section>

      {/* ── Speed ─────────────────────────────────────────────────────────── */}
      <Section
        eyebrow="Native speed"
        title="As fast as native. Nothing to install."
        lead="The developer is written in Rust and compiled for the browser, and its heavy lifting runs on your graphics card: tone and colour, but also diffuse, local contrast, glow and film grain. Sliders move the full-size photo at your screen’s frame rate. Nothing to download or update, and the same app on macOS, Windows, Linux and your phone."
        aside={<Stats />}
      />

      {/* ── Decentralised ─────────────────────────────────────────────────── */}
      <Section
        band
        eyebrow="Decentralised"
        title="Decentrawhat?"
        lead={
          <>
            <Text as="span" color="fg" fontWeight="semibold">
              It means nobody can hold your photos hostage. Not even us.
            </Text>{' '}
            RAWtisserie isn’t one website: it’s software anyone can run. rawtisserie.com is one instance of it. You can
            run another, and instances send photos to each other.
          </>
        }
        aside={<Instances />}
        flip
      >
        <Points
          columns={1}
          items={[
            {
              icon: <Cloud />,
              title: 'Use ours',
              text: 'Sign in to rawtisserie.com and that’s it: your photos are stored in France, backed up, and the app is kept up to date for you.',
            },
            {
              icon: <Server />,
              title: 'Or run your own',
              text: 'RAWtisserie is open source (AGPL). Run it with Docker on a server of your own, or on your laptop for a trip with bad wifi.',
            },
            {
              icon: <ArrowUpDown />,
              title: 'Move whenever you like',
              text: 'Send a selection or your whole library to another instance: originals, edits and their history, tags, presets and LUTs. Nothing to export first, nothing left behind.',
            },
          ]}
        />
      </Section>

      {/* ── Everywhere ────────────────────────────────────────────────────── */}
      <Section
        eyebrow="Everywhere"
        title="Your library goes where you go"
        lead="Browse, cull and develop on your phone, with layouts made for it rather than a shrunken desktop. On airport wifi, run RAWtisserie on your laptop, then send what you did to the cloud once you’re back online. And find any photo by what’s in it (“red boat at sunset”), by camera, lens or date, or by where it’s in focus."
        aside={<Phones />}
      />

      {/* ── Serious processing ────────────────────────────────────────────── */}
      <Section
        eyebrow="Processing"
        title="Serious processing, easy to start"
        lead="The developer works on the light itself: a linear Rec. 2020 pipeline, scene-referred from the sensor until filmic tone mapping brings it to the screen, so exposure and colour behave as light does and highlights roll off instead of clipping. Every photo starts auto-toned. When you want more, nothing is hidden or simplified."
        aside={
          <Shot
            src={developerScreen}
            alt="The developer: the scopes and the history on the left, the photo in the middle, color balance’s controls on the right"
          />
        }
      />

      {/* ── Modules ───────────────────────────────────────────────────────── */}
      <Section
        eyebrow="Modules"
        title="Room for the look you’re after"
        lead="Beyond the basics of exposure and white balance, modules for creative work. Mask any of them, use it twice, and shape the light and colour wherever you want."
      >
        <SimpleGrid columns={{ base: 1, sm: 2, lg: 3 }} gap={{ base: '8', md: '10' }}>
          {MODULE_SHOWS.map((show) => (
            <Stack key={show.id} gap="3">
              <BeforeAfter
                before={moduleImage(show.id, 'before')}
                after={moduleImage(show.id, 'after')}
                position={show.position}
                label={`${show.title}: the photo without it and with it`}
              />
              <Stack gap="1">
                <Heading as="h3" textStyle="md" fontWeight="semibold">
                  {show.title}
                </Heading>
                <Text textStyle="sm" color="fg.muted">
                  {show.text}
                </Text>
              </Stack>
            </Stack>
          ))}
          <Stack gap="3" justify="center" p="6" borderRadius="lg" bg="bg.subtle">
            <Heading as="h3" textStyle="md" fontWeight="semibold">
              And more
            </Heading>
            <Text textStyle="sm" color="fg.muted">
              Multiple exposure blends another photo into this one, film grain grows from the size and number of the
              film’s crystals, and the contrast equalizer sets contrast by the size of detail. Diffuse or sharpen,
              retouch, lens correction and perspective, the tone equalizer, and a colour calibration that matches any
              light.
            </Text>
          </Stack>
        </SimpleGrid>
      </Section>
      <Section
        eyebrow="Speed edit"
        title="Hold a key, move the mouse"
        lead={`On a computer, your eyes stay on the photo, not on the panel. Hold ${key('KeyQ')} and move the mouse (or scroll) to set the exposure, ${key('KeyW')} the contrast, ${key('KeyE')} the saturation, ${key('KeyR')} the white balance; let go, and it’s applied. Or tap the key, move, and click. Shift goes faster, Ctrl or ⌘ finer, and every key can be changed or added in Settings.`}
        aside={<SpeedKeys />}
        flip
      >
        <Button
          variant="outline"
          borderRadius="full"
          alignSelf="start"
          onClick={() => scrollTo(TRY)}
          css={{ [TOUCH_ONLY]: { display: 'none' } }}
        >
          <ArrowUp /> Try it in the demo above
        </Button>
      </Section>

      {/* ── Safe ──────────────────────────────────────────────────────────── */}
      <Section
        eyebrow="Safe"
        title="Your photos are safe here"
        lead="Your original files are never changed: every edit is a recipe beside them, with its whole history. On rawtisserie.com they’re stored with OVHcloud in France, under European law, and copied within minutes to an archive in another region that the server itself can’t delete from. You never manage updates or back up before one: the project takes ownership of every update."
        aside={
          <Shot
            src={libraryScreen}
            alt="The library: filters on the left, the grid of photos, the selected photo’s details on the right"
          />
        }
      >
        <ChakraLink
          as="button"
          onClick={() => toQuestion(SAFE_QUESTION)}
          color="orange.fg"
          fontWeight="medium"
          alignSelf="start"
        >
          How we keep your photos safe <ArrowRight size="1em" />
        </ChakraLink>
      </Section>

      {/* ── Other goodies ─────────────────────────────────────────────────── */}
      <Section eyebrow="And more" title="Other goodies">
        <Points
          items={[
            {
              icon: <Users />,
              title: 'Share with the people that matter',
              text: 'Share 1 or a billion pictures with a link: a selection, a collection or a search. You decide what other people see, and whether they can download the originals.',
            },
            {
              icon: <Bot />,
              title: 'Let an assistant do the chores, safely',
              text: 'Connect Claude or another AI assistant through the built-in MCP connector. Ask it to tag a trip by place, cull the blurry shots, or try a new look on a copy. Every edit it makes lands in the history, and photos it deletes go to the trash, which only you can empty.',
            },
            {
              icon: <Zap />,
              title: 'Fast mode, on any connection',
              text: 'A RAW file opens in about 3 seconds from a light copy of a few MB, made once on the server. It develops exactly as the original, which follows behind it on a computer, or when you ask on a phone, to export or to denoise.',
            },
            {
              icon: <Focus />,
              title: 'Did the focus land?',
              text: 'Where each photo is sharp is measured when it comes in. Press Alt+F (Option+F on a Mac) while culling, and its edges light up in green, the sharper the brighter: you see at a glance whether the eye is in focus, up to 10 photos side by side.',
            },
            {
              icon: <Frame />,
              title: 'Exports ready to post',
              text: 'Presets for Instagram’s portrait, square and story, the web, A4 print and a 16-bit archive, with a border or a frame to a chosen aspect ratio, and your tags written into the file.',
            },
          ]}
        />
      </Section>

      {/* ── Where it's going: what's open now, and what comes next ───────── */}
      <Section
        band
        eyebrow="The plan"
        title="Open now, and what comes next"
        lead="The developer is here for everyone, today. The cloud library is being tested in a private beta before it opens."
      >
        <Points
          columns={3}
          items={[
            {
              tag: 'Now · free',
              title: 'The developer',
              text: 'Open to everyone, without an account. Your RAW files are developed and exported in your browser.',
            },
            {
              tag: 'Now · private beta',
              title: 'The library',
              text: 'Storage, fast mode, culling, sharing and agents, tested by invitation while it’s polished.',
            },
            {
              tag: 'Next · paid',
              title: 'The library, for everyone',
              text: 'You pay for what you store, not for features or per seat. Heavier processing in the cloud, like denoising in the background, comes with the storage plans.',
              later: true,
            },
          ]}
        />
      </Section>

      {/* ── Who makes it ──────────────────────────────────────────────────── */}
      <Section
        eyebrow="Who"
        title="Who’s behind it"
        lead="This project is driven by Thibaut, a photographer and software engineer who wanted his loved ones to see his photo collection in full resolution with zero setup, and a way to reach and edit his whole archive without carrying hard drives around, or worrying about backing them up somewhere else."
      />

      {/* ── FAQ ───────────────────────────────────────────────────────────── */}
      <Section id={FAQ} band eyebrow="FAQ" title="Questions">
        <Accordion.Root
          multiple
          variant="plain"
          value={openFaq}
          onValueChange={(e) => setOpenFaq(e.value)}
          maxW="3xl"
          borderTopWidth="1px"
          borderColor="border.muted"
        >
          {QUESTIONS.map(({ id, question, answer }) => (
            <Accordion.Item
              key={id}
              value={id}
              data-faq={id}
              borderBottomWidth="1px"
              borderColor="border.muted"
              // Clear of the sticky header when scrolled to.
              scrollMarginTop="20"
            >
              <Accordion.ItemTrigger py="4" cursor="pointer" gap="4">
                <Heading as="h3" flex="1" fontSize={{ base: 'md', md: 'lg' }} letterSpacing="-0.01em" textAlign="start">
                  {question}
                </Heading>
                <Accordion.ItemIndicator color="fg.muted" />
              </Accordion.ItemTrigger>
              <Accordion.ItemContent>
                <Accordion.ItemBody pt="0" pb="5" color="fg.muted" lineHeight="1.6">
                  {answer}
                </Accordion.ItemBody>
              </Accordion.ItemContent>
            </Accordion.Item>
          ))}
        </Accordion.Root>
      </Section>

      <Footer onFaq={toFaq} />
    </Box>
  );
}

/** The FAQ question the Safe section links to. */
const SAFE_QUESTION = 'safe';

/** The FAQ: safety first. Every answer says what rawtisserie.com does today. `id`: the accordion's, and what links find it by (`data-faq`). */
const QUESTIONS: readonly { id: string; question: string; answer: ReactNode }[] = [
  {
    id: SAFE_QUESTION,
    question: 'How safe are my photos?',
    answer:
      'Your originals are stored with OVHcloud in Gravelines, France. Each one is also copied within minutes to an archive in Paris, in another region, which the server itself can’t write to or delete from. The database, with your edits, tags and collections, is backed up and copied to Paris too.',
  },
  {
    id: 'what-if-ovh-catches-fire-again',
    question: 'What if OVH catches fire again?',
    answer:
      'Your photos would come back. The archive in Paris is a long way from Gravelines, and the server can’t write to it or delete from it. If the Gravelines data centre were lost, your photos, and your edits up to the last day, would come back from Paris.',
  },
  {
    id: 'why-should-i-trust-you-with-them',
    question: 'Why should I trust you with them?',
    answer:
      'Because mine are there too. I built RAWtisserie for my own photos, and my most important memories live in it. Keeping them safe isn’t a line in a policy for me: it’s the reason the project exists.',
  },
  {
    id: 'what-does-decentralised-mean-here',
    question: 'What does “decentralised” mean here?',
    answer:
      'That rawtisserie.com is one place to keep your library, not the only one. RAWtisserie is open source, so anyone can run an instance of it, and instances send photos to each other: a selection, or a whole library with its edits, history, tags, presets and LUTs. If you ever want to leave, you take everything with you, to a server of your own or someone else’s.',
  },
  {
    id: 'is-it-really-as-fast-as-a-native-app',
    question: 'Is it really as fast as a native app?',
    answer:
      'The developer’s pipeline is Rust, compiled to WebAssembly, and what moves as you drag a slider runs on your graphics card through WebGL and WebGPU. On a recent laptop, a frame of tone and colour takes a couple of milliseconds, so sliders follow at your screen’s frame rate. The demo above shows each frame’s time on your own machine.',
  },
  {
    id: 'are-my-original-files-ever-changed',
    question: 'Are my original files ever changed?',
    answer:
      'Never. Edits are recipes kept beside the original, with their whole history. You can always go back to the file as your camera wrote it.',
  },
  { id: 'are-my-photos-used-to-train-ai', question: 'Are my photos used to train AI?', answer: 'No.' },
  {
    id: 'which-cameras-are-supported',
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
    id: 'do-i-have-to-upload-huge-raw-files-over',
    question: 'Do I have to upload huge RAW files over my connection?',
    answer:
      'Once, at import, and uploads resume if they’re interrupted. After that, fast mode opens a light copy of a few MB in about 3 seconds, from any device. The full file is fetched only when you need it, for exports or raw denoise.',
  },
  {
    id: 'i-edit-in-darktable-or-ansel-can-i-bring',
    question: 'I edit in darktable or Ansel. Can I bring my edits?',
    answer:
      'Your darktable and Ansel sidecars are read at import, and their edits come along as a starting point. Each photo gets a report of the modules that came along, fully or approximately, and of those that were dropped. The programs differ, so it’s never the exact same image.',
  },
  {
    id: 'is-it-safe-to-let-an-ai-assistant-into-m',
    question: 'Is it safe to let an AI assistant into my library?',
    answer:
      'It goes through the same safeguards as you. Every edit lands in the history, where you can undo it. Deleted photos go to the trash, labelled with the assistant’s name, and only you can empty it. Originals are never changed. You can disconnect it at any time from Settings.',
  },
  {
    id: 'how-much-will-it-cost',
    question: 'How much will it cost?',
    answer:
      'The developer is free. The library will be priced by the storage you use, not by features or seats. Prices aren’t set yet: beta testers will hear first. Running your own instance is free.',
  },
  {
    id: 'does-it-work-offline',
    question: 'Does it work offline?',
    answer:
      'Yes, if you run RAWtisserie on your own computer. On a poor connection, like airport wifi, run it locally: import your SD card, cull and develop your photos, then send them to the cloud when you’re back online.',
  },
];

/** A small uppercase label: a section's, or the hero's. */
function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <Text
      fontFamily="label"
      textStyle="xs"
      textTransform="uppercase"
      letterSpacing="widest"
      color="orange.fg"
      fontWeight="semibold"
    >
      {children}
    </Text>
  );
}

/**
 * The page's one section layout: a label, a heading and a lead, then `children` under
 * them. With `aside`, what it shows sits beside them (on their left with `flip`; given
 * less of the row with `narrow`), under them on phones; without, `children` take the
 * whole width. `band`: on the subtle background, to set a section apart.
 */
function Section({
  id,
  eyebrow,
  title,
  lead,
  aside,
  flip,
  narrow,
  band,
  children,
}: {
  id?: string;
  eyebrow: string;
  title: string;
  lead?: ReactNode;
  aside?: ReactNode;
  flip?: boolean;
  narrow?: boolean;
  band?: boolean;
  children?: ReactNode;
}) {
  const heading = (
    <Stack gap="3" maxW="2xl">
      <Eyebrow>{eyebrow}</Eyebrow>
      <Heading as="h2" fontSize={{ base: '2xl', md: '4xl' }} letterSpacing="-0.02em" lineHeight="1.15">
        {title}
      </Heading>
      {lead && (
        <Text color="fg.muted" textStyle={{ base: 'md', md: 'lg' }} lineHeight="1.6">
          {lead}
        </Text>
      )}
    </Stack>
  );
  const [text, shown] = narrow ? ['3fr', '2fr'] : ['2fr', '3fr'];
  return (
    <Box
      as="section"
      id={id}
      scrollMarginTop="14"
      bg={band ? 'bg.subtle' : undefined}
      borderTopWidth={band ? '1px' : undefined}
      borderBottomWidth={band ? '1px' : undefined}
      borderColor="border.muted"
    >
      <Container maxW="6xl" py={{ base: '14', md: '20' }}>
        {aside ? (
          <Grid
            templateColumns={{ base: '1fr', lg: flip ? `${shown} ${text}` : `${text} ${shown}` }}
            gap={{ base: '8', lg: '14' }}
            alignItems="center"
          >
            <Stack gap={{ base: '6', md: '8' }} order={{ lg: flip ? 2 : 1 }}>
              {heading}
              {children}
            </Stack>
            <Box order={{ lg: flip ? 1 : 2 }} minW="0">
              {aside}
            </Box>
          </Grid>
        ) : (
          <Stack gap={{ base: '8', md: '10' }}>
            {heading}
            {children}
          </Stack>
        )}
      </Container>
    </Box>
  );
}

interface PointItem {
  icon?: ReactNode;
  /** A label above the title, in place of an icon (the plan's stages). */
  tag?: string;
  title: string;
  text: string;
  /** What's to come: its label quieter. */
  later?: boolean;
}

/** The page's one list: points in a grid of `columns` (two by default), one a row on phones. */
function Points({ items, columns = 2 }: { items: readonly PointItem[]; columns?: 1 | 2 | 3 }) {
  return (
    <SimpleGrid
      columns={{ base: 1, sm: Math.min(columns, 2), md: columns }}
      columnGap={{ base: '6', md: '10' }}
      rowGap={{ base: '6', md: '8' }}
    >
      {items.map(({ icon, tag, title, text, later }) => (
        <Stack key={title} gap="2" borderTopWidth="1px" borderColor="border.muted" pt="4">
          {tag && (
            <Text
              fontFamily="label"
              textStyle="xs"
              textTransform="uppercase"
              letterSpacing="wider"
              fontWeight="semibold"
              color={later ? 'fg.subtle' : 'orange.fg'}
            >
              {tag}
            </Text>
          )}
          <HStack gap="2">
            {icon && (
              <Icon size="sm" color="orange.fg">
                {icon}
              </Icon>
            )}
            <Heading as="h3" fontSize={{ base: 'md', md: 'lg' }} letterSpacing="-0.01em">
              {title}
            </Heading>
          </HStack>
          <Text color="fg.muted" lineHeight="1.6">
            {text}
          </Text>
        </Stack>
      ))}
    </SimpleGrid>
  );
}

/** A screenshot. `width` × `height`: its size (a window's by default); `narrow`: capped on small screens. */
function Shot({
  src,
  alt,
  width = 1600,
  height = 915,
  narrow,
}: {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  narrow?: boolean;
}) {
  return (
    <Image
      src={src}
      alt={alt}
      // The screenshot's size, so the page doesn't move as it loads.
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
      w="full"
      maxW={narrow ? { base: 'md', lg: 'none' } : undefined}
      mx="auto"
      h="auto"
      borderRadius="lg"
      borderWidth="1px"
      borderColor="border.muted"
      boxShadow="lg"
    />
  );
}

/**
 * The speed section's figures. Measured (docs/PERFORMANCE.md): the GPU's point pass on an
 * M3 Max, 2 ms a frame at 1344×896; drags at the screen's rate, `useRenderLoop` capping
 * at 60 a second. Change them with the measures.
 */
function Stats() {
  const stats = [
    { value: '60', unit: 'fps', text: 'Slider drags on the full-size photo, at a 60 Hz screen’s rate' },
    { value: '~2', unit: 'ms', text: 'A frame of tone and colour on a recent laptop’s graphics card' },
    { value: '0', unit: 'installs', text: 'Nothing to download, update or keep in sync between computers' },
  ];
  return (
    <Stack gap="0" borderRadius="xl" borderWidth="1px" borderColor="border.muted" bg="bg.panel" overflow="hidden">
      {stats.map(({ value, unit, text }, i) => (
        <Flex
          key={unit}
          gap={{ base: '4', md: '6' }}
          align="center"
          px={{ base: '5', md: '7' }}
          py={{ base: '4', md: '5' }}
          borderTopWidth={i ? '1px' : undefined}
          borderColor="border.muted"
        >
          <HStack gap="1.5" align="baseline" minW={{ base: '28', md: '36' }} flexShrink={0}>
            <Text
              fontFamily="numeric"
              fontSize={{ base: '3xl', md: '5xl' }}
              fontWeight="700"
              letterSpacing="-0.03em"
              lineHeight="1"
              color="orange.fg"
            >
              {value}
            </Text>
            <Text fontFamily="label" textStyle="xs" textTransform="uppercase" letterSpacing="wider" color="fg.muted">
              {unit}
            </Text>
          </HStack>
          <Text color="fg.muted" textStyle="sm" lineHeight="1.5">
            {text}
          </Text>
        </Flex>
      ))}
    </Stack>
  );
}

const MODULE_IMAGES = import.meta.glob<string>('./modules/*.avif', { eager: true, import: 'default', query: '?url' });

/** A module showcase's image (`moduleShows.ts`), as bundled. */
function moduleImage(id: string, side: 'before' | 'after'): string {
  const url = MODULE_IMAGES[`./modules/${id}.${side}.avif`];
  if (!url) throw new Error(`No ${side} image for the ${id} module: run scripts/landing-modules.ts`);
  return url;
}

/**
 * A before/after pair the pointer wipes across: the "before" on the left of the line, which
 * follows a fine pointer's moves or a finger's drags (vertical drags still scroll), and goes
 * back to the middle when it leaves.
 */
function BeforeAfter({
  before,
  after,
  position,
  label,
}: {
  before: string;
  after: string;
  position?: string;
  label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const split = (at: number) => box.current?.style.setProperty('--split', `${at.toFixed(2)}%`);
  const follow = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    split(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  };
  const image = {
    w: 'full',
    h: 'full',
    objectFit: 'cover',
    objectPosition: position,
    loading: 'lazy',
    decoding: 'async',
  } as const;
  const tag = {
    position: 'absolute',
    top: '2',
    px: '2',
    py: '0.5',
    borderRadius: 'sm',
    bg: 'blackAlpha.600',
    color: 'white',
    textStyle: 'xs',
    fontFamily: 'label',
    textTransform: 'uppercase',
    letterSpacing: 'wider',
    pointerEvents: 'none',
  } as const;
  return (
    <Box
      ref={box}
      role="img"
      aria-label={label}
      data-testid="before-after"
      position="relative"
      aspectRatio="3 / 2"
      overflow="hidden"
      borderRadius="lg"
      bg="bg.muted"
      cursor="ew-resize"
      css={{ '--split': '50%', touchAction: 'pan-y' }}
      onPointerMove={follow}
      onPointerDown={follow}
      onPointerLeave={() => split(50)}
    >
      <Image src={after} alt="" {...image} />
      <Box position="absolute" inset="0" css={{ clipPath: 'inset(0 calc(100% - var(--split)) 0 0)' }}>
        <Image src={before} alt="" {...image} />
      </Box>
      {/* Over the photo: white, whatever the look. */}
      <Box
        position="absolute"
        top="0"
        bottom="0"
        left="var(--split)"
        w="2px"
        ms="-1px"
        bg="white"
        opacity={0.85}
        pointerEvents="none"
      />
      <Text {...tag} left="2">
        Before
      </Text>
      <Text {...tag} right="2">
        After
      </Text>
    </Box>
  );
}

/**
 * Speed edit drawn: the default keys (`SPEED_KEYS`, as the visitor's layout labels them)
 * with what each drives, and the layout to label them in, shared with the demo.
 */
function SpeedKeys() {
  const [layout, setLayout] = useSpeedLayout();
  const rows = [SPEED_KEYS.slice(0, 4), SPEED_KEYS.slice(4)];
  const named = SPEED_KEYS.map(({ code, name }) => `${keyLabel(code, layout)} ${name.toLowerCase()}`).join(', ');
  return (
    <Stack gap="3" align="center" w="full">
      <Stack
        gap="3"
        role="img"
        aria-label={`Speed edit’s keys: ${named}.`}
        p={{ base: '5', md: '6' }}
        borderRadius="xl"
        borderWidth="1px"
        borderColor="border.muted"
        bg="bg.panel"
      >
        {rows.map((row, r) => (
          // The second row sits a little to the right, as on a keyboard.
          <HStack key={r} gap="1" align="start" ps={r ? '5' : undefined}>
            {row.map(({ code, name }) => (
              <Stack key={code} gap="1.5" align="center" w="4.5rem">
                <Flex
                  boxSize="12"
                  align="center"
                  justify="center"
                  borderRadius="lg"
                  borderWidth="1px"
                  borderColor="border.emphasized"
                  // A key's depth: its lower edge.
                  boxShadow="0 3px 0 0 var(--chakra-colors-border-emphasized)"
                  bg="bg"
                  fontFamily="numeric"
                  fontWeight="semibold"
                  textStyle="lg"
                >
                  {keyLabel(code, layout)}
                </Flex>
                <Text textStyle="xs" color="fg.muted" textAlign="center" lineHeight="1.2">
                  {name}
                </Text>
              </Stack>
            ))}
          </HStack>
        ))}
      </Stack>
      <HStack gap="1" role="group" aria-label="Keyboard layout">
        {(['qwerty', 'azerty'] as const).map((l) => (
          <Button
            key={l}
            size="xs"
            variant={layout === l ? 'subtle' : 'ghost'}
            colorPalette={layout === l ? 'orange' : 'gray'}
            aria-pressed={layout === l}
            onClick={() => setLayout(l)}
          >
            {l.toUpperCase()}
          </Button>
        ))}
      </HStack>
    </Stack>
  );
}

/**
 * "Decentrawhat?" drawn: three instances and what goes between them, as it works today
 * (roadmap 8.10: a server sends to another one it can reach, so a laptop sends to the
 * cloud, and the cloud to a server of one's own; not yet to a laptop).
 */
function Instances() {
  const node = (icon: ReactNode, name: string, text: string, ours?: boolean) => (
    <HStack
      gap="4"
      p={{ base: '4', md: '5' }}
      borderRadius="xl"
      borderWidth="1px"
      borderColor={ours ? 'orange.solid' : 'border.emphasized'}
      bg="bg.panel"
      boxShadow={ours ? 'md' : undefined}
    >
      <Flex
        boxSize="10"
        flexShrink={0}
        align="center"
        justify="center"
        borderRadius="lg"
        bg={ours ? 'orange.subtle' : 'bg.muted'}
        color={ours ? 'orange.fg' : 'fg.muted'}
      >
        <Icon size="md">{icon}</Icon>
      </Flex>
      <Stack gap="0.5">
        <Text fontWeight="semibold">{name}</Text>
        <Text textStyle="sm" color="fg.muted">
          {text}
        </Text>
      </Stack>
    </HStack>
  );
  const link = (icon: ReactNode, text: string) => (
    <HStack gap="3" ps={{ base: '7', md: '8' }} py="3" color="fg.muted">
      <Box alignSelf="stretch" borderLeftWidth="2px" borderStyle="dashed" borderColor="orange.solid" />
      <Icon size="sm" color="orange.fg">
        {icon}
      </Icon>
      <Text textStyle="sm">{text}</Text>
    </HStack>
  );
  return (
    <Stack
      gap="0"
      role="img"
      aria-label="Three RAWtisserie instances: your laptop sends to rawtisserie.com, which sends to and from a server of your own"
      maxW="md"
      mx="auto"
      w="full"
    >
      {node(<Laptop />, 'Your laptop', 'For the trip with bad wifi')}
      {link(<ArrowDown />, 'Back online: send what you shot')}
      {node(<Cloud />, 'rawtisserie.com', 'Ours: hosted in France, kept up to date', true)}
      {link(<ArrowUpDown />, 'Move a selection, or everything')}
      {node(<Server />, 'Your own server', 'Runs in Docker, with disk or S3 storage')}
    </Stack>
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
      {phone(phoneLibraryScreen, 'The library on a phone: two photos a row', '0')}
      {phone(phoneDeveloperScreen, 'The developer on a phone: the photo above its modules', '10')}
    </SimpleGrid>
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
function WhenNear({ root, children }: { root: React.RefObject<HTMLElement | null>; children: ReactNode }) {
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
const PIN_FOR = 0.9;
/** How far below where it's pinned the gallery's top is when it starts to develop, as a share of the window's height: almost there. */
const DEVELOP_FROM = 0.08;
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
