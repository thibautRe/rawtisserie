# Agents (MCP)

An AI agent can work in your library with you: find photos ("the best of last weekend's
hike"), look at them, rate, tag and sort them into collections, and edit them with your
presets, styles and modules. RAWtisserie serves the [Model Context Protocol](https://modelcontextprotocol.io)
at `https://<your instance>/mcp`, so any MCP client can connect: Claude Code, Claude
Desktop, and others.

## Connecting

**Claude (claude.ai, Desktop, mobile):** in Claude's **Settings → Connectors**, add a
custom connector with the address `https://<your instance>/mcp`. Claude sends you here to
sign in: you see who asks and where you'll be sent back, and tick what it may do (see
below). The connection appears in RAWtisserie's **Settings → Agents**, where its menu
changes its name and what it may do, or revokes it.

**Claude Code** signs in the same way:

```sh
claude mcp add --transport http rawtisserie https://<your instance>/mcp
```

then `/mcp` in Claude Code to sign in. The page warns that it sends you back to a program
on your computer: allow it only if you just started connecting.

**Any other client** that signs in with OAuth works the same way. One that doesn't takes a
token instead: in **Settings → Agents**, make a token for the agent, tick what it may do,
and copy it (it's shown once). The dialog gives the command for Claude Code:

```sh
claude mcp add --transport http rawtisserie https://<your instance>/mcp \
  --header "Authorization: Bearer rtt_…"
```

What an agent may do:

- **Read** (always): search the library, see photos, their metadata, tags, collections,
  presets and edits.
- **Curate**: ratings, flags, colour labels, tags, titles and descriptions, corrections of
  a photo's metadata (capture time, camera, lens, GPS…); sorting photos into collections;
  creating, renaming and moving tags and collections (a tag moved to `People|Alice` takes
  the tags under it along), and tag redirects (renames can leave one, so the old name
  arriving again follows); saved searches; the order of a photo's versions. Agents can also rename or move many
  collections at once ("name every day collection of 2026 as its date and place"),
  checking it first; only through agents for now.
  Curating also lets an agent **import** files from where it runs (your computer, for
  Claude Code): it checks which the library has already, then sends the others itself,
  each to an address of its own that only takes that file. The import is listed in the
  library's Imports with the agent's name. Sidecars (`.xmp`) aren't read: the agent gives
  the tags, rating and label itself.
- **Edit**: apply presets, styles and LUTs, set a module's parameters, switch modules on
  and off, mask them, auto-tune filmic and the tone curve, undo and redo; copy a photo's
  edits to others (as copy and paste does: not its crop, retouching or lens correction
  unless asked); save presets and styles from a photo and rename them; make another
  version of a photo (a copy of its edits, or a fresh start) to try something without
  touching the first.
- **Delete** (never ticked for you): move photos to the trash and back, delete and merge
  tags and collections, delete presets and styles; with Curate, **merge a camera's JPEGs
  into their RAW files** (below) (a deleted collection's photos stay in the library, in no
  collection). No photo is ever deleted for good through an agent: emptying the trash
  stays in the app. The trash says which agent moved a photo there.

Change what a connection or a token may do from its menu in Settings → Agents: it applies
from the agent's next request (some apps read the tools when a conversation starts: start a
new one). Revoke it there to cut the agent off. Tokens for other
instances (Other instances, Receiving) can't be used by agents, nor the other way round.

## What it does

- Every edit is a history entry, labelled with the token's name ("Exposure: ev 0.9
  (Claude Code)"): undo it in the developer as any other. After an edit on one photo the
  agent sees it rendered.
- An action can take a filter instead of photos ("every photo tagged People|Alice rated
  3 or more"): it then applies to all the photos the filter matches, as Ctrl+A in the
  library does. Edits go to 200 photos at most at once.
- A photo open in the developer follows an agent's edits: within a few seconds it takes
  them, and says what changed. If you were changing it at the same moment, your change is
  refused (the version changed elsewhere) until you reload. Neither side's edits are lost.
- Retouching is done in the app; exports stay in the app too.
- An agent can give you links into the app: to the library with the filters it searched
  with, to a photo selected there (among those filters or in the whole library), or to a
  photo in the developer.
- An agent's requests are limited to 120 a minute per token.

## Looking and measuring

Besides seeing a photo, an agent can see it before and after a change (any two steps of
its history), check the final image's histogram and clipping, and measure what a module
reads (where a tone curve's nodes fall on this photo, which hues a mask would pick)
before adding it. It crops in the frame it sees, to an aspect ratio if asked ("a 4:5
crop on the couple"), and can start a photo over from its defaults (undo brings the
edits back). It can't export yet.

## JPEGs and their RAW files

Imported both, a RAW file and its camera's JPEG are two photos. When the JPEGs were
culled and tagged first, an agent can merge each into its RAW file: the RAW gets its tags
(but those you ask to leave behind, like a workflow tag), the higher rating, its label,
flag, title and description when it has none, and its collection; the JPEG goes to the
trash. Its edits don't carry over (they're a JPEG's). The agent finds each JPEG's RAW file
by capture time (same camera, within a second; the file names, a date in front ignored,
tell apart a burst), says which it can't pair and why rather than guess, and checks the
merge before making it. "Import the RAW files in this folder and merge them over their
JPEGs tagged workflows|need-raw" is one job: a RAW file is merged once the server has read
it (its first render).

## Culling

An agent can tell which shots are sharp, from the same focus map the loupe shows (Alt/Option+F):
it measures how blurred the edges are in areas it names (the faces, the subject) on
several photos at once, and can look at a photo with the sharp edges tinted green. It's
best at comparing the shots of a burst on the same subject; noise makes a few sharp
edges anywhere, so it judges one photo alone less surely. "Flag the soft shots of this
burst, keep the sharpest" is the kind of thing it does well.

## Masks

An agent can make local edits ("brighten the face", "darken the sky"): it adds a module
instance and masks it, as you would in the developer.

- It places shapes (ellipses, gradients, polygons) where it sees the subject. To place
  them it looks at the photo with a grid labelled in fractions of the frame, zoomed in on
  a region if needed. Shapes are stored on the sensor like yours, so they follow a crop
  or rotation made later.
- It picks the ranges (luminance, saturation, hue, colour channels) from the module's
  input, as "Show the module input" lets you see it. It can look at those views, or
  measure areas it names (the face, the wall behind it) to find the values that tell
  them apart.
- It can mask by depth (near to far: a background, a foreground) or by sky, looking at
  the photo's depth or sky map first, as the mask editor's view of it shows it.
- Edge-aware feathering makes a rough shape follow the subject's edges, and a mask can
  reuse another instance's mask, inverted or not, as the developer's can.
- It combines these parts as the developer's list does: in order, each added to the parts
  above it, intersected, subtracted or excluded, inverted or faded on its own.
- After each change it sees the photo rendered and the mask in yellow, and corrects it.
  Its masks are ordinary masks: open the photo in the developer to adjust them by hand.

Brush strokes are painted in the app only: an agent keeps the ones it finds, but doesn't
paint new ones.
