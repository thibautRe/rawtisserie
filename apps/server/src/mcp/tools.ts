/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type TokenScope } from '@rawtisserie/api';
import type { McpServer } from '@modelcontextprotocol/server';
import { type Api } from './api.ts';
import { agentLabel } from './values.ts';
import { registerCollections } from './tools/collections.ts';
import { registerCuration } from './tools/curation.ts';
import { registerEdits } from './tools/edits.ts';
import { registerExports } from './tools/exports.ts';
import { registerImports } from './tools/imports.ts';
import { registerLibrary } from './tools/library.ts';
import { registerMasks } from './tools/masks.ts';
import { registerPresets } from './tools/presets.ts';
import { registerSearches } from './tools/searches.ts';
import { registerTags } from './tools/tags.ts';
import { registerTrash } from './tools/trash.ts';

export const INSTRUCTIONS = `RAWtisserie is a photo library and RAW developer. Its library lists versions of photos
(a photo can have several versions, each with its own curation and edits); a version's id is what tools take as "id".
Find photos with search_photos (filters as in the library's sidebar) and look at them with view_photo.
Tags are paths whose levels are separated by "|" ("People|Alice"); collections are folders, given by path too ("2024|Japan").
Edits are a recipe: a list of module instances (exposure, filmic, colour balance…), each with parameters. Every edit
is a history entry the user can undo in the app. Read describe_module before setting a module's parameters.
Actions on many photos can take a filter instead of ids: they then apply to every photo it matches, so check the count
with search_photos first.
Local edits use masks (set_mask): shapes placed in the frame you see (fractions of its width and height: view_photo with
grid shows them, and a region zooms in), a range of the photo's depth (near to far: a background, a foreground), its
sky (how surely each part is sky), and
ranges of luminance, saturation, hue or colour channels measured on the module's input. Measure an area with
measure_photo, or look at a channel, the depth or the sky with view_photo's show, to choose the ranges;
edge-aware feathering makes a rough shape follow the subject's edges. Check the mask with view_photo's show before
judging the edit.
Modules always run in this order, whatever their place in a list: raw denoise, multiple exposure, retouch, lens,
geometry (crop), diffuse, contrast equalizer, glow, film grain, exposure, colour calibration (white balance, channel
mixer), colour balance, colour primaries, tone curve, filmic (tone mapping to the display), LUT. A module's mask and measures read its
input, what the modules before it made: before colour calibration, colours are as shot; a mask can only reuse the mask
of a module that runs earlier. To try a look without touching a photo, duplicate it first (create_version).
Some looks have no module of their own: a vignette is the built-in Vignette preset of exposure (list_presets), halation
is glow with a red hue, a split-tone is colour balance's per-range mixers or tone curves. Crop with set_crop, and compare
a change with view_photo's compare.
To show the user something in the app, give them a link: search_photos and library_overview answer one to the library
with their filters, get_photo one to the photo selected in the library and one to it in the developer. To point at a
photo among filtered ones, add "&selected=<its id>" to the filters' link. Users want to open the photos you tell them
about: whenever you name photos, link each one (or the search showing them), rather than giving only file names.`;

export { Filters } from './tools/common.ts';

/** What a module of tools registers with: the server, the user's API, and what the token may do. */
export interface ToolContext {
  server: McpServer;
  api: Api;
  has: (scope: TokenScope) => boolean;
  /** The server's address, as the client reached it. */
  origin: string;
  links: ReturnType<typeof appLinks>;
  /** History labels say the agent made the entry, by its token's name. */
  labelled: (label: string) => string;
  read: { readonly readOnlyHint: true; readonly openWorldHint: false };
}

/** Links to the app at `origin` (the server's, as the client reached it). */
export function appLinks(origin: string) {
  return {
    /** The library with the filters in `query` (its query string), and the version `selected` selected. */
    library(query: string, selected?: string) {
      const params = new URLSearchParams(query);
      for (const key of ['limit', 'offset']) params.delete(key);
      if (selected) params.set('selected', selected);
      const search = params.toString();
      return `${origin}/${search ? `?${search}` : ''}`;
    },
    develop: (id: string) => `${origin}/versions/${id}/develop`,
  };
}

/**
 * The tools a token's scopes give, by domain (`tools/`): each registers its own under the
 * scope it needs, and calls the app's routes (`Api`) as the token's user.
 */
export function registerTools(
  server: McpServer,
  api: Api,
  scopes: readonly TokenScope[],
  agent: string,
  origin: string,
) {
  const context: ToolContext = {
    server,
    api,
    has: (scope) => scopes.includes(scope),
    origin,
    links: appLinks(origin),
    labelled: (label) => agentLabel(label, agent),
    read: { readOnlyHint: true, openWorldHint: false },
  };
  registerLibrary(context);
  registerCuration(context);
  registerTags(context);
  registerCollections(context);
  registerSearches(context);
  registerImports(context);
  registerPresets(context);
  registerEdits(context);
  registerMasks(context);
  registerTrash(context);
  registerExports(context);
}
