# Agents (MCP)

An AI agent can work in your library with you: find photos ("the best of last weekend's
hike"), look at them, rate, tag and sort them into collections, and edit them with your
presets, styles and modules. RAWtisserie serves the [Model Context Protocol](https://modelcontextprotocol.io)
at `https://<your instance>/mcp`, so any MCP client can connect: Claude Code, Claude
Desktop, and others.

## Connecting

1. In **Settings → Agents**, make a token for the agent. Tick what it may do:
   - **Read** (always): search the library, see photos, their metadata, tags,
     collections, presets and edits.
   - **Curate**: ratings, flags, colour labels, tags, titles and descriptions; sorting
     photos into collections; creating, renaming and moving tags and collections (a tag
     moved to `People|Alice` takes the tags under it along).
   - **Edit**: apply presets and styles, set a module's parameters, switch modules on and
     off, mask them, undo and redo.
   - **Delete**: move photos to the trash and back, delete and merge tags and collections
     (a deleted collection's photos stay in the library, in no collection). No photo is
     ever deleted for good through an agent: emptying the trash stays in the app.
2. Copy the token (it's shown once). For Claude Code, the dialog gives the command:

   ```sh
   claude mcp add --transport http rawtisserie https://<your instance>/mcp \
     --header "Authorization: Bearer rtt_…"
   ```

   Other clients take the same address and an `Authorization: Bearer` header.

Revoke a token in the same place to cut the agent off. Tokens for other instances (Other
instances, Receiving) can't be used by agents, nor the other way round.

## What it does

- Every edit is a history entry, labelled with the token's name ("Exposure: ev 0.9
  (Claude Code)"): undo it in the developer as any other. After an edit on one photo the
  agent sees it rendered.
- An action can take a filter instead of photos ("every photo tagged People|Alice rated
  3 or more"): it then applies to all the photos the filter matches, as Ctrl+A in the
  library does. Edits go to 200 photos at most at once.
- A photo open in the developer doesn't follow an agent's edits yet: its next change is
  refused (the version changed elsewhere) until you reload it. Neither side's edits are
  lost.
- Retouching and crops are done in the app; exports and imports stay in the app too.
- An agent's requests are limited to 120 a minute per token.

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
- Edge-aware feathering makes a rough shape follow the subject's edges, and a mask can
  reuse another instance's mask, inverted or not, as the developer's can.
- After each change it sees the photo rendered and the mask in yellow, and corrects it.
  Its masks are ordinary masks: open the photo in the developer to adjust them by hand.

Brush strokes are painted in the app only: an agent keeps the ones it finds, but doesn't
paint new ones.
