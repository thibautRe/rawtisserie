/** Presets, styles and LUTs: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import {
  AUTO_TUNE_KINDS,
  BUILTIN_LUTS,
  BUILTIN_PRESETS,
  BUILTIN_STYLES,
  MODULE_KINDS,
  MODULE_TITLES,
  type UserLut,
  PRESET_GROUPS,
  PRESET_KINDS,
  type Preset,
  applyPresetToRecipe,
  applyStyle,
  canAppendPreset,
  modulePresetPayload,
  styleFromRecipe,
} from '@rawtisserie/pipeline';
import { z } from 'zod';
import { ApiError } from '../api.ts';
import {
  Uuid,
  Target,
  json,
  handle,
  ownLut,
  targetIds,
  currentRecipe,
  afterEdit,
  editRecipes,
  allPresets,
  findPreset,
  pickInstances,
  MAX_EDITED,
  editResult,
} from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerPresets({ server, api, has, labelled, read }: ToolContext) {
  /** A preset or style of the user's by id or name: built-in ones can't change. */
  const ownPreset = async (ref: string, type?: Preset['type']) => {
    const all = (await api.get<{ presets: Preset[] }>('/api/presets')).presets;
    const named = all.filter(
      (p) => (p.id === ref || p.name.toLowerCase() === ref.toLowerCase()) && (!type || p.type === type),
    );
    if (!named.length) {
      const builtIn = [...BUILTIN_PRESETS, ...BUILTIN_STYLES].some((p) => p.id === ref || p.name === ref);
      throw new ApiError(
        404,
        builtIn ? `“${ref}” is built in: it can't change` : `No preset or style “${ref}” of yours`,
      );
    }
    if (named.length > 1)
      throw new ApiError(400, `Several are called “${ref}”: give the id (${named.map((p) => p.id).join(', ')})`);
    return { preset: named[0]!, all };
  };

  if (has('read')) {
    server.registerTool(
      'list_presets',
      {
        title: 'List presets and styles',
        description:
          "Module presets (settings for one module) and styles (several modules), the user's and the built-in ones.",
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const all = await allPresets(api);
        return json({
          presets: all
            .filter((p) => p.type === 'module')
            .map((p) => ({ id: p.id, name: p.name, module: p.moduleKind, builtIn: p.builtIn })),
          styles: all
            .filter((p) => p.type === 'style')
            .map((p) => ({
              id: p.id,
              name: p.name,
              builtIn: p.builtIn,
              modules: p.type === 'style' ? p.payload.modules.map((m) => m.kind) : [],
            })),
        });
      }),
    );

    server.registerTool(
      'list_luts',
      {
        title: 'List LUTs',
        description:
          "Creative LUTs (3D colour tables) for the lut module: the user's own and the built-in ones. Set one with " +
          'set_module, module "lut" (newInstance for another), params {lut: {id, name}}.',
        inputSchema: z.object({}),
        annotations: read,
      },
      handle(async () => {
        const { luts } = await api.get<{ luts: UserLut[] }>('/api/luts');
        return json({
          luts: [
            ...luts.map((l) => ({ id: l.lutId, name: l.name, builtIn: false })),
            ...BUILTIN_LUTS.filter((l) => !l.retired).map((l) => ({
              id: l.id,
              name: l.name,
              description: l.description,
              builtIn: true,
            })),
          ],
        });
      }),
    );
  }

  if (has('edit')) {
    server.registerTool(
      'apply_preset',
      {
        title: 'Apply a module preset',
        description:
          'Apply a module preset (list_presets) to photos, as a new history entry on each: to the first instance ' +
          `of its module, or with newInstance onto a new one. At most ${MAX_EDITED} photos at once. With one ` +
          'photo, answers it rendered.',
        inputSchema: z.object({
          target: Target,
          preset: z.string().describe('Its id or name'),
          module: z.enum(MODULE_KINDS).optional().describe('Its module, when several presets have that name'),
          newInstance: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ target, preset: ref, module, newInstance }) => {
        const preset = findPreset(await allPresets(api), ref, 'module', module);
        if (preset.type !== 'module') throw new ApiError(400, 'That’s a style: apply_style');
        const ids = await targetIds(api, target, MAX_EDITED);
        const asNew = !!newInstance && canAppendPreset(preset.moduleKind);
        const label = labelled(
          `${MODULE_TITLES[preset.moduleKind]}: preset ${preset.name}${asNew ? ' (new instance)' : ''}`,
        );
        const outcome = await editRecipes(api, ids, label, (r) =>
          applyPresetToRecipe(r, preset.moduleKind, preset.payload, asNew),
        );
        return afterEdit(api, ids, editResult(outcome));
      }),
    );

    server.registerTool(
      'apply_style',
      {
        title: 'Apply a style',
        description:
          'Apply a style (list_presets: several modules) to photos, as a new history entry on each; with append, ' +
          `its instances go after the photo's own rather than replacing them. At most ${MAX_EDITED} photos at once.`,
        inputSchema: z.object({
          target: Target,
          style: z.string().describe('Its id or name'),
          append: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ target, style: ref, append }) => {
        const style = findPreset(await allPresets(api), ref, 'style');
        if (style.type !== 'style') throw new ApiError(400, 'That’s a module preset: apply_preset');
        const ids = await targetIds(api, target, MAX_EDITED);
        const label = labelled(`Style: ${style.name}${append ? ' (appended)' : ''}`);
        const outcome = await editRecipes(api, ids, label, (r) => applyStyle(r, style.payload, !!append));
        return afterEdit(api, ids, editResult(outcome));
      }),
    );

    server.registerTool(
      'save_preset',
      {
        title: 'Save a module preset',
        description:
          "Save one module instance of a photo as a preset of the user's (list_presets; apply_preset applies it), " +
          'as the developer does: all its parameters, or some groups of them; with its mask if asked; marked to ' +
          'auto-tune if asked (filmic, tone curve). A preset of that module with that name is replaced only with replace.',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          module: z.string().describe('An instance id (get_photo), or a kind: its first instance'),
          name: z.string().trim().min(1).max(200),
          groups: z
            .array(z.string())
            .optional()
            .describe('Only these groups of parameters, for modules that have them (the error lists them)'),
          includeMask: z.boolean().optional(),
          autoTune: z.boolean().optional(),
          replace: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, module, name, groups, includeMask, autoTune, replace }) => {
        const recipe = await currentRecipe(api, id);
        const m = recipe.modules.find((x) => x.id === module) ?? recipe.modules.find((x) => x.kind === module);
        if (!m) throw new ApiError(404, `No module “${module}” in this photo's recipe (get_photo lists them)`);
        if (!PRESET_KINDS.includes(m.kind)) throw new ApiError(400, `${MODULE_TITLES[m.kind]} has no presets`);
        const defined = Object.keys(PRESET_GROUPS[m.kind] ?? {});
        const unknown = (groups ?? []).filter((g) => !defined.includes(g));
        if (unknown.length)
          throw new ApiError(
            400,
            defined.length
              ? `${MODULE_TITLES[m.kind]}'s groups are ${defined.join(', ')}`
              : `${MODULE_TITLES[m.kind]} has no groups: its presets hold all its parameters`,
          );
        if (autoTune && !AUTO_TUNE_KINDS.includes(m.kind))
          throw new ApiError(400, `${MODULE_TITLES[m.kind]} has no auto-tune`);
        const { presets } = await api.get<{ presets: Preset[] }>('/api/presets');
        const same = presets.find((p) => p.type === 'module' && p.moduleKind === m.kind && p.name === name);
        if (same && !replace)
          throw new ApiError(409, `There is a ${MODULE_TITLES[m.kind]} preset “${name}”: replace it?`);
        const payload = modulePresetPayload(
          m.kind,
          m.params as never,
          recipe.shapes,
          groups?.length ? groups : undefined,
          includeMask ? (m.mask ?? undefined) : undefined,
          !!autoTune,
        );
        const saved = await api.post<Preset>('/api/presets', { type: 'module', moduleKind: m.kind, name, payload });
        return json({
          id: saved.id,
          name: saved.name,
          module: m.kind,
          replaced: !!same,
          params: Object.keys(payload.params),
        });
      }),
    );

    server.registerTool(
      'save_style',
      {
        title: 'Save a style',
        description:
          "Save some of a photo's module instances as a style of the user's (list_presets; apply_style applies it): " +
          'by default the enabled ones but crop, retouch and lens, with their masks. A style with that name is ' +
          'replaced only with replace.',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          name: z.string().trim().min(1).max(200),
          modules: z.array(z.string()).optional().describe('Instance ids (get_photo) or kinds to include'),
          autoTune: z
            .array(z.string())
            .optional()
            .describe('Instances (filmic, tone curve) to auto-tune on each photo the style is applied to'),
          replace: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, name, modules, autoTune, replace }) => {
        const recipe = await currentRecipe(api, id);
        const picked = pickInstances(recipe, modules);
        if (!picked.length) throw new ApiError(400, 'Nothing to save: no enabled module but crop, retouch and lens');
        const tuned = picked.filter((m) => autoTune?.includes(m.id) || autoTune?.includes(m.kind));
        const { presets } = await api.get<{ presets: Preset[] }>('/api/presets');
        const same = presets.find((p) => p.type === 'style' && p.name === name);
        if (same && !replace) throw new ApiError(409, `There is a style “${name}”: replace it?`);
        const payload = styleFromRecipe(
          recipe,
          picked.map((m) => m.id),
          { autoTune: Object.fromEntries(tuned.map((m) => [m.id, true])) },
        );
        const saved = await api.post<Preset>('/api/presets', { type: 'style', name, payload });
        return json({ id: saved.id, name: saved.name, modules: picked.map((m) => m.id), replaced: !!same });
      }),
    );

    server.registerTool(
      'rename_preset',
      {
        title: 'Rename a preset or style',
        description: "Rename one of the user's presets or styles (built-in ones can't change).",
        inputSchema: z.object({
          preset: z.string().describe('Its id or name'),
          type: z.enum(['module', 'style']).optional().describe('When a preset and a style share the name'),
          name: z.string().trim().min(1).max(200),
        }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ preset: ref, type, name }) => {
        const { preset } = await ownPreset(ref, type);
        await api.patch(`/api/presets/${preset.id}`, { name });
        return json({ id: preset.id, was: preset.name, name });
      }),
    );

    server.registerTool(
      'rename_lut',
      {
        title: 'Rename a LUT',
        description: "Rename one of the user's LUTs (list_luts; built-in ones can't change). Recipes using it keep it.",
        inputSchema: z.object({ lut: z.string().describe('Its name or id'), name: z.string().trim().min(1).max(200) }),
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      handle(async ({ lut, name }) => {
        const found = await ownLut(api, lut);
        await api.patch(`/api/luts/${found.id}`, { name });
        return json({ id: found.lutId, was: found.name, name });
      }),
    );
  }

  if (has('delete')) {
    server.registerTool(
      'delete_lut',
      {
        title: 'Remove a LUT',
        description:
          "Remove one of the user's LUTs from their list (list_luts). Recipes that use it keep rendering with it.",
        inputSchema: z.object({ lut: z.string().describe('Its name or id') }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ lut }) => {
        const found = await ownLut(api, lut);
        await api.delete(`/api/luts/${found.id}`);
        return json({ removed: found.name });
      }),
    );

    server.registerTool(
      'delete_preset',
      {
        title: 'Delete a preset or style',
        description: "Delete one of the user's presets or styles. Photos it was applied to keep their edits.",
        inputSchema: z.object({
          preset: z.string().describe('Its id or name'),
          type: z.enum(['module', 'style']).optional(),
        }),
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      handle(async ({ preset: ref, type }) => {
        const all = (await api.get<{ presets: Preset[] }>('/api/presets')).presets;
        const named = all.filter(
          (p) => (p.id === ref || p.name.toLowerCase() === ref.toLowerCase()) && (!type || p.type === type),
        );
        if (named.length !== 1)
          throw new ApiError(
            named.length ? 400 : 404,
            named.length ? `Several are called “${ref}”: give the id` : `No preset or style “${ref}” of yours`,
          );
        await api.delete(`/api/presets/${named[0]!.id}`);
        return json({ deleted: named[0]!.name, type: named[0]!.type });
      }),
    );
  }
}
