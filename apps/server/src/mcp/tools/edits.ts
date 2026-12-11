/** Edits: modules, crop, history: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type PhotoDetail, type VersionFrame } from '@rawtisserie/api';
import {
  AUTO_TUNE_KINDS,
  MASKABLE_KINDS,
  MODULE_KINDS,
  MODULE_TITLES,
  SINGLE_INSTANCE_KINDS,
  applyStyle,
  defaultRecipe,
  defaultModuleParams,
  normalizeEditParams,
  styleFromRecipe,
  updateInstance,
} from '@rawtisserie/pipeline';
import { lensfun } from '@rawtisserie/pipeline/node';
import { z } from 'zod';
import { ApiError } from '../api.ts';
import { describeModule } from '../modules.ts';
import { cropTo, difference } from '../values.ts';
import {
  Uuid,
  Target,
  Region,
  handle,
  targetIds,
  entry,
  currentRecipe,
  afterEdit,
  editRecipes,
  resolveInstance,
  pickInstances,
  changed,
  short,
  MAX_EDITED,
  editResult,
  moveHistory,
} from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerEdits({ server, api, has, labelled, read }: ToolContext) {
  if (has('read')) {
    server.registerTool(
      'describe_module',
      {
        title: 'Describe a module',
        description:
          "A module kind's parameters: what each one does, its unit and range (TypeScript declarations with comments), " +
          'and the defaults of a new instance.',
        inputSchema: z.object({ kind: z.enum(MODULE_KINDS) }),
        annotations: read,
      },
      handle(async ({ kind }) => ({
        content: [
          {
            type: 'text',
            text:
              `${MODULE_TITLES[kind]} (${kind})` +
              (SINGLE_INSTANCE_KINDS.includes(kind) ? ', one instance at most' : ', may have several instances') +
              (MASKABLE_KINDS.includes(kind) ? ', maskable (set_mask)' : '') +
              `.\n\n${describeModule(kind)}\n\nDefaults: ${JSON.stringify(defaultModuleParams[kind])}`,
          },
        ],
      })),
    );
  }

  if (has('edit')) {
    server.registerTool(
      'set_module',
      {
        title: 'Set a module',
        description:
          'Change one module instance of a photo (get_photo lists them): its parameters (only those given change; ' +
          'describe_module says what they are), switch it on or off, or add a new instance. A new history entry; ' +
          'answers the photo rendered. Unknown parameters and invalid values are refused, with why.',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          module: z
            .string()
            .describe('An instance id from get_photo, or a module kind (its first instance, added if missing)'),
          newInstance: z.boolean().optional().describe('Add a new instance of the kind after the others, and set it'),
          enabled: z.boolean().optional(),
          params: z.record(z.string(), z.unknown()).optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, module, newInstance, enabled, params }) => {
        let label = '';
        let setId = '';
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const { kind, instanceId, recipe: next0 } = resolveInstance(recipe, module, newInstance);
            setId = instanceId;
            let next = next0;
            const known = Object.keys(defaultModuleParams[kind]);
            const unknown = Object.keys(params ?? {}).filter((k) => !known.includes(k));
            if (unknown.length)
              throw new ApiError(
                400,
                `${MODULE_TITLES[kind]} has no parameter ${unknown.join(', ')}; its parameters: ${known.join(', ')}`,
              );
            next = updateInstance(next, kind, instanceId, {
              ...(enabled !== undefined && { enabled }),
              ...(params && { params: params as never }),
              // Parameters set by hand: switched on, as in the developer.
              ...(params && enabled === undefined && { enabled: true }),
            });
            const normalized = normalizeEditParams(next);
            const set = normalized.modules.find((m) => m.id === instanceId);
            const problems: string[] = [];
            for (const [key, value] of Object.entries(params ?? {})) {
              const kept = (set?.params as Record<string, unknown> | undefined)?.[key];
              const d = difference(value, kept, key);
              if (d)
                problems.push(
                  `${d.path}: ${short(d.sent)} isn't valid (describe_module ${kind}); it would be ${short(d.kept)}`,
                );
            }
            if (problems.length) throw new ApiError(400, problems.join('\n'));
            const what = Object.entries(params ?? {}).map(([k, v]) => changed(k, v));
            if (enabled !== undefined) what.unshift(enabled ? 'on' : 'off');
            label = labelled(
              `${MODULE_TITLES[kind]}${newInstance ? ' (new instance)' : ''}: ${what.join(', ') || 'added'}`,
            );
            return normalized;
          },
        );
        return afterEdit(api, [id], { ...editResult(outcome), module: setId });
      }),
    );

    server.registerTool(
      'copy_edits',
      {
        title: 'Copy edits to other photos',
        description:
          "Copy a photo's edits onto others, as the developer's copy and paste does: its module instances (by " +
          'default the enabled ones but crop, retouch and lens, which belong to their image), with their masks. ' +
          "Each replaces the target's instance of its kind (its first one with the first…), or with append is " +
          `added after them. A new history entry on each; at most ${MAX_EDITED} photos.`,
        inputSchema: z.object({
          from: Uuid.describe('The photo (version) to copy from'),
          target: Target,
          modules: z
            .array(z.string())
            .optional()
            .describe('Instance ids (get_photo) or kinds (all their instances) to copy; default as described'),
          append: z.boolean().optional(),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ from, target, modules, append }) => {
        const [source, recipe] = await Promise.all([entry(api, from), currentRecipe(api, from)]);
        const picked = pickInstances(recipe, modules);
        if (!picked.length) throw new ApiError(400, 'Nothing to copy: no enabled module but crop, retouch and lens');
        const style = styleFromRecipe(
          recipe,
          picked.map((m) => m.id),
        );
        const ids = (await targetIds(api, target, MAX_EDITED)).filter((id) => id !== from);
        const label = labelled(`Paste from ${source.filename.replace(/\.[^.]+$/, '')}${append ? ' (appended)' : ''}`);
        const outcome = await editRecipes(api, ids, label, (r) => applyStyle(r, style, !!append));
        return afterEdit(api, ids, {
          ...editResult(outcome),
          copied: picked.map((m) => m.id),
        });
      }),
    );

    server.registerTool(
      'auto_tune',
      {
        title: 'Auto-tune',
        // The developer's "Max range" (filmic's white and black on the scene's extremes) has
        // no tool: an agent sets the exposures it wants with set_module.
        description:
          "Run a module's auto-tune, as the developer's wand does: filmic's default white and black exposures, " +
          'widened where the photo goes past them (then its dynamic range scaling), the tone curve fitted ' +
          "to it, or colour primaries' colours picked from the photo placed again at the hue of their areas (after edits before it). " +
          `A new history entry on each photo; at most ${MAX_EDITED}. With one photo, answers the ` +
          'values it found, rendered.',
        inputSchema: z.object({
          target: Target,
          modules: z
            .array(z.enum(AUTO_TUNE_KINDS as unknown as ['filmic', 'toneCurve', 'colorPrimaries']))
            .min(1)
            .optional()
            .describe('filmic (the default), toneCurve, colorPrimaries, or several'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ target, modules }) => {
        const kinds = modules ?? ['filmic'];
        const ids = await targetIds(api, target, MAX_EDITED);
        const label = labelled(`Auto-tune: ${kinds.map((k) => MODULE_TITLES[k]).join(', ')}`);
        const outcome = await editRecipes(api, ids, label, (recipe) => {
          let next = recipe;
          for (const kind of kinds) {
            const id = next.modules.find((m) => m.kind === kind)?.id ?? kind;
            next = updateInstance(next, kind, id, { enabled: true });
            // Resolved by the render worker, which writes the entry back (`autoTune.ts`).
            next = { ...next, modules: next.modules.map((m) => (m.id === id ? { ...m, autoTune: true as const } : m)) };
          }
          return next;
        });
        const result = await afterEdit(api, ids, editResult(outcome));
        if (ids.length !== 1 || !outcome.edited.length) return result;
        const tuned = (await currentRecipe(api, ids[0]!)).modules.filter((m) => (kinds as string[]).includes(m.kind));
        const found = {
          type: 'text' as const,
          text: JSON.stringify({
            tuned: tuned.map((m) => ({ id: m.id, ...(m.autoTune && { pending: true }), params: m.params })),
          }),
        };
        return { ...result, content: [found, ...result.content] };
      }),
    );

    server.registerTool(
      'set_crop',
      {
        title: 'Crop a photo',
        description:
          'Crop to a part of the frame as you see it now (view_photo with grid gives positions), and/or to an ' +
          'aspect ratio: the crop grows around its centre to that ratio (so what you framed stays in), then fits ' +
          'inside the photo. reset brings back the whole photo. A new history entry; answers it rendered.',
        inputSchema: z.object({
          id: Uuid,
          rect: Region.optional().describe('[x0, y0, x1, y1] of the frame as view_photo shows it now'),
          aspect: z
            .string()
            .regex(/^(original|\d+(\.\d+)?:\d+(\.\d+)?)$/)
            .optional()
            .describe('"4:5", "1:1", "9:16", "3:2"… (width:height), or "original" (the uncropped photo\'s)'),
          reset: z.boolean().optional().describe('The whole photo again (an aspect, if given, applies to it)'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, rect, aspect, reset }) => {
        if (!rect && !aspect && !reset) throw new ApiError(400, 'Give a rect, an aspect, or reset');
        const frame = await api.get<VersionFrame>(`/api/versions/${id}/frame`);
        let label = '';
        let crop = { x: 0, y: 0, width: 1, height: 1 };
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const geometry = recipe.modules.find((m) => m.kind === 'geometry');
            // The crop is stored in fractions of the uncropped (corrected) frame.
            const c = geometry?.enabled
              ? (geometry.params as { crop: typeof crop }).crop
              : { x: 0, y: 0, width: 1, height: 1 };
            const [a, b] = aspect && aspect !== 'original' ? aspect.split(':').map(Number) : [0, 0];
            const ratio =
              aspect === 'original' ? frame.width / c.width / (frame.height / c.height) : aspect ? a! / b! : undefined;
            crop = cropTo(c, frame, { rect, aspect: ratio, reset });
            label = labelled(reset && !aspect ? 'Crop: reset' : `Crop${aspect ? `: ${aspect}` : ''}`);
            return updateInstance(recipe, 'geometry', geometry?.id ?? 'geometry', {
              enabled: true,
              params: { crop },
            });
          },
        );
        const after = await api.get<VersionFrame>(`/api/versions/${id}/frame`).catch(() => null);
        return afterEdit(api, [id], {
          ...editResult(outcome),
          crop,
          ...(after && { frame: `${after.width}×${after.height}` }),
        });
      }),
    );

    server.registerTool(
      'reset_edits',
      {
        title: 'Reset to the defaults',
        description:
          'Start a photo over from the recipe a new import gets (lens correction, auto-tuned filmic), as a new ' +
          'history entry: undo brings the edits back. To keep them and try something else, create_version instead.',
        inputSchema: z.object({ id: Uuid }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id }) => {
        const d = await api.get<PhotoDetail>(`/api/versions/${id}`);
        if (!d.exif) throw new ApiError(409, 'Not read yet: try again once the photo is rendered');
        const outcome = await editRecipes(api, [id], labelled('Reset to defaults'), () =>
          defaultRecipe(d.exif!, lensfun()),
        );
        return afterEdit(api, [id], editResult(outcome));
      }),
    );

    server.registerTool(
      'create_version',
      {
        title: 'Duplicate a photo (create a version)',
        description:
          "Duplicate a photo into another version, next to this one (as the developer's Versions menu does), to try " +
          'a look without touching it: a copy of ' +
          'it with its edits, or with fromOriginal a fresh start from the default recipe. It keeps the curation ' +
          '(rating, flag, label, tags, title). Answers the new version (its id is what edits take), rendered.',
        inputSchema: z.object({
          id: Uuid.describe('A version of the photo'),
          fromOriginal: z.boolean().optional().describe('Start from the original rather than copy its edits'),
          name: z.string().max(200).optional().describe('The new version\'s name ("Black and white")'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, fromOriginal, name }) => {
        const made = await api.post<PhotoDetail>(`/api/versions/${id}/duplicate`, { fromOriginal: !!fromOriginal });
        if (name) await api.patch(`/api/versions/${made.id}`, { versionName: name });
        return afterEdit(api, [made.id], {
          id: made.id,
          version: `${made.versions.find((v) => v.id === made.id)?.index} of ${made.versions.length}`,
          ...(name && { name }),
          from: fromOriginal ? 'the original' : 'a copy of its edits',
        });
      }),
    );

    server.registerTool(
      'undo',
      {
        title: 'Undo',
        description:
          "Step a photo's history back (steps entries, 1 by default): the entries stay, and redo brings them back.",
        inputSchema: z.object({ id: Uuid, steps: z.number().int().min(1).optional() }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, steps }) => moveHistory(api, id, -(steps ?? 1))),
    );

    server.registerTool(
      'redo',
      {
        title: 'Redo',
        description: "Step a photo's history forward again, over entries undone.",
        inputSchema: z.object({ id: Uuid, steps: z.number().int().min(1).optional() }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, steps }) => moveHistory(api, id, steps ?? 1)),
    );
  }
}
