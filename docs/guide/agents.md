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
   - **Curate**: ratings, flags, colour labels, tags, titles and descriptions, collections.
   - **Edit**: apply presets and styles, set a module's parameters, switch modules on and
     off, undo and redo.
   - **Delete**: move photos to the trash and back, delete and merge tags. Nothing is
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
- Masks, retouching and crops are drawn in the app; exports and imports stay in the app too.
- An agent's requests are limited to 120 a minute per token.
