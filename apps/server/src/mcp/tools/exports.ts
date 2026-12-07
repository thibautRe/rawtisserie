/** Exports rendered on the server, for admins (roadmap M6, server exports): the agents' tools (see `../tools.ts`). */
import { MAX_SERVER_EXPORT, SERVER_EXPORT_HOURS, type ServerExport, type ServerExportCreated } from '@rawtisserie/api';
import {
  BUILTIN_EXPORT_PRESETS,
  COLOR_SPACES,
  DEFAULT_EXPORT_SETTINGS,
  EXPORT_FORMATS,
  FILENAME_TOKENS,
  type ExportPreset,
  type ExportSettings,
  METADATA_MODES,
  SHARPENING,
  normalizeExportSettings,
} from '@rawtisserie/pipeline';
import { z } from 'zod';
import { ApiError } from '../api.ts';
import { FINISH_MS, Target, Uuid, apiTarget, handle, json } from './common.ts';
import type { ToolContext } from '../tools.ts';

const values = <T extends string>(list: readonly { value: T }[]) => list.map((x) => x.value) as [T, ...T[]];

/** A ratio typed as `4:5`, `16/9` or `1.91`: width over height. */
function ratio(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:[:/x]\s*(\d+(?:\.\d+)?)\s*)?$/i.exec(text);
  if (!m) return null;
  const r = Number(m[1]) / (m[2] === undefined ? 1 : Number(m[2]));
  return Number.isFinite(r) && r >= 0.01 && r <= 100 ? r : null;
}

const Size = z
  .object({
    longEdge: z.number().int().min(16).max(65_535).optional(),
    shortEdge: z.number().int().min(16).max(65_535).optional(),
    width: z.number().int().min(16).max(65_535).optional(),
    height: z.number().int().min(16).max(65_535).optional(),
    megapixels: z.number().min(0.01).max(10_000).optional(),
  })
  .describe(
    'Within what: a long edge, a short edge, a width and/or a height, or megapixels (one of them; none: full ' +
      'resolution). In pixels of the framed image when there is a frame.',
  );

const Frame = z
  .object({
    border: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("The border's width, as a fraction of the photo's shorter side (0.05: 5 %)"),
    aspect: z
      .string()
      .optional()
      .describe(
        'The framed image\'s ratio, width:height ("4:5" for a portrait post, "1:1", "16:9", "1.91"); the photo ' +
          "sits in it with the border at least. None: the photo's own",
      ),
    position: z
      .tuple([z.number().min(0).max(1), z.number().min(0).max(1)])
      .optional()
      .describe('Where the photo sits in the room an aspect adds: [x, y], 0.5 centred (the default)'),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .describe('The border\'s colour, "#ffffff" (the default)'),
    lineWidth: z.number().min(0).max(1).optional().describe("A line around the photo: its width, as border's"),
    lineGap: z.number().min(0).max(1).optional().describe("The line's distance from the photo, as border's"),
    lineColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .describe("The line's colour"),
  })
  .describe('A frame around the photo (a border, and a ratio such as 4:5 for social networks)');

/** The export dialog's settings from a preset and what the agent gave on top. */
function settingsFrom(
  base: ExportSettings,
  given: {
    format?: ExportSettings['format'] | undefined;
    quality?: number | undefined;
    colorSpace?: ExportSettings['colorSpace'] | undefined;
    sharpening?: ExportSettings['sharpening'] | undefined;
    metadata?: ExportSettings['metadata'] | undefined;
    filename?: string | undefined;
    size?: z.infer<typeof Size> | undefined;
    frame?: z.infer<typeof Frame> | null | undefined;
  },
): ExportSettings {
  const s: ExportSettings = structuredClone(base);
  if (given.format) s.format = given.format;
  if (given.quality !== undefined) s.quality = given.quality;
  if (given.colorSpace) s.colorSpace = given.colorSpace;
  if (given.sharpening) s.sharpening = given.sharpening;
  if (given.metadata) s.metadata = given.metadata;
  if (given.filename) s.filename = given.filename;
  const z = given.size;
  if (z) {
    if (z.longEdge) s.size = { ...s.size, mode: 'longEdge', longEdge: z.longEdge };
    else if (z.shortEdge) s.size = { ...s.size, mode: 'shortEdge', shortEdge: z.shortEdge };
    else if (z.width || z.height) s.size = { ...s.size, mode: 'fit', width: z.width ?? 0, height: z.height ?? 0 };
    else if (z.megapixels) s.size = { ...s.size, mode: 'megapixels', megapixels: z.megapixels };
    else s.size = { ...s.size, mode: 'full' };
  }
  if (given.frame === null) s.framed = false;
  else if (given.frame) {
    const f = given.frame;
    s.framed = true;
    if (f.border !== undefined) s.frame.size = f.border;
    if (f.position) s.frame.position = f.position;
    if (f.color) s.frame.color = f.color;
    if (f.lineWidth !== undefined) s.frame.line = f.lineWidth;
    if (f.lineGap !== undefined) s.frame.lineOffset = f.lineGap;
    if (f.lineColor) s.frame.lineColor = f.lineColor;
    if (f.aspect !== undefined) {
      const r = ratio(f.aspect);
      if (!r) throw new ApiError(400, `"${f.aspect}" isn't a ratio such as 4:5, 16:9 or 1.91`);
      // As the export dialog keeps it: long side over short side, and which way.
      s.frame.aspect = Math.max(r, 1 / r);
      s.frame.orientation = r < 1 ? 'portrait' : r > 1 ? 'landscape' : 'auto';
      s.frameAspect = { preset: 'custom', custom: f.aspect.trim() };
    }
  }
  return normalizeExportSettings(s);
}

export function registerExports({ server, api, has, origin }: ToolContext) {
  // Exports render on the server: admins only for now (the route refuses others too).
  if (!has('read') || !api.user?.isAdmin) return;

  /** What an agent is told of an export: its files, with their addresses once given. */
  const brief = (e: ServerExport, link?: string) => ({
    id: e.id,
    status: e.status,
    expiresAt: e.expiresAt,
    files: e.files.map((f) => ({
      name: f.name,
      versionId: f.versionId,
      status: f.status,
      ...(f.error && { error: f.error }),
      ...(f.size !== null && { size: f.size }),
      ...(link && { url: `${origin}${link}/${f.position}` }),
    })),
  });

  server.registerTool(
    'export_photos',
    {
      title: 'Export photos',
      description:
        `Export photos as files, rendered on the server with their current edits, as the app's export dialog does ` +
        `(at most ${MAX_SERVER_EXPORT} at once): JPEG, PNG or TIFF, at a size, with output sharpening, an optional ` +
        'frame (a border, and a ratio such as 4:5 for social networks), metadata and file names. Start from one of the ' +
        "export presets (the built-in ones or the user's, by name) or from the defaults (full-size JPEG, quality 92, " +
        'sRGB). It waits a while for the files; each one made has a url to download it from (curl -sSfLO --remote-' +
        `header-name <url>), valid ${SERVER_EXPORT_HOURS} hours, without signing in: keep them. If it isn't done ` +
        'when it answers, follow it with get_export (the urls stay the same). Raw denoise makes a photo take minutes.',
      inputSchema: z.object({
        target: Target,
        preset: z
          .string()
          .optional()
          .describe(
            `An export preset's name: ${BUILTIN_EXPORT_PRESETS.map((p) => `"${p.name}"`).join(', ')}, or the user's`,
          ),
        format: z.enum(values(EXPORT_FORMATS)).optional(),
        quality: z.number().int().min(1).max(100).optional().describe('JPEG quality, 1–100'),
        colorSpace: z.enum(values(COLOR_SPACES)).optional(),
        size: Size.optional(),
        sharpening: z.enum(values(SHARPENING)).optional().describe('Output sharpening, for the size exported'),
        metadata: z.enum(values(METADATA_MODES)).optional().describe('What the files say of the photo'),
        frame: Frame.nullable().optional().describe(`${Frame.description}; null: none (when a preset has one)`),
        filename: z
          .string()
          .max(200)
          .optional()
          .describe(
            `File name pattern without extension: ${FILENAME_TOKENS.map((t) => `${t.token} (${t.description})`).join(', ')}`,
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ target, preset, ...given }) => {
      let base = DEFAULT_EXPORT_SETTINGS;
      if (preset) {
        const { presets } = await api.get<{ presets: ExportPreset[] }>('/api/export-settings');
        const found = [...presets, ...BUILTIN_EXPORT_PRESETS].find(
          (p) => p.name.toLowerCase() === preset.trim().toLowerCase(),
        );
        if (!found) throw new ApiError(400, `No export preset is named "${preset}"`);
        base = normalizeExportSettings(found.settings);
      }
      const settings = settingsFrom(base, given);
      const made = await api.post<ServerExportCreated>('/api/exports', {
        target: await apiTarget(api, target),
        settings,
      });
      // Waits a while for the files (clients give up on a call after a minute or so).
      const until = Date.now() + FINISH_MS;
      let current = made.export;
      while (current.status === 'running' && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 1000));
        current = await api.get<ServerExport>(`/api/exports/${current.id}`);
      }
      return json(brief(current, made.link));
    }),
  );

  server.registerTool(
    'get_export',
    {
      title: 'Follow an export',
      description:
        "Where an export export_photos started stands: each file's status (waiting, done or failed, with why). " +
        'Download the files done from the urls export_photos answered.',
      inputSchema: z.object({ id: Uuid.describe("The export's id (export_photos' answer)") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ id }) => json(brief(await api.get<ServerExport>(`/api/exports/${id}`)))),
  );
}
