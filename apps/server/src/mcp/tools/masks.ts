/** Masks: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type VersionFrame } from '@rawtisserie/api';
import {
  BLEND_MODES,
  type DrawnShape,
  MASKABLE_KINDS,
  SOURCE_MASK_KINDS,
  MODULE_TITLES,
  type Mask,
  defaultModuleParams,
  freshShapeId,
  normalizeEditParams,
  rasterSources,
  removeMask,
  sortedShapes,
  updateInstance,
  updateMask,
} from '@rawtisserie/pipeline';
import { z } from 'zod';
import { ApiError } from '../api.ts';
import { type AgentShape, toAgentShape, toRecipeShape } from '../masks.ts';
import { difference } from '../values.ts';
import {
  Uuid,
  Range,
  HueRange,
  ShapeInput,
  json,
  handle,
  inspectView,
  maskable,
  currentRecipe,
  afterEdit,
  editRecipes,
  resolveInstance,
  inputOf,
  changed,
  short,
  editResult,
} from './common.ts';
import type { ToolContext } from '../tools.ts';

export function registerMasks({ server, api, has, labelled, read }: ToolContext) {
  if (has('read')) {
    server.registerTool(
      'get_mask',
      {
        title: "Read a module's mask",
        description:
          "A module instance's mask, with its shapes placed in the frame as set_mask takes them (fractions of the " +
          "frame), so it can be given back changed. The photo's frame size says what the feather's pixels are.",
        inputSchema: z.object({ id: Uuid, module: z.string().describe('A module instance id (get_photo), or a kind') }),
        annotations: read,
      },
      handle(async ({ id, module }) => {
        const recipe = await currentRecipe(api, id);
        const m = maskable(recipe, module);
        if (!m.mask) return json({ module: m.id, mask: null });
        const frame = await api.get<VersionFrame>(`/api/versions/${id}/frame`);
        const { drawn, ...rest } = m.mask;
        const shapes = drawn.flatMap((d) => {
          const shape = recipe.shapes?.[d.shape];
          return shape ? [toAgentShape(frame, d.shape, d.op, shape)] : [];
        });
        const feather = Math.round((rest.feather / Math.min(frame.width, frame.height)) * 1e4) / 1e4;
        return json({
          module: m.id,
          rangesRead: inputOf(recipe, m.id),
          mask: { ...rest, feather, shapes },
        });
      }),
    );
  }

  if (has('edit')) {
    server.registerTool(
      'set_mask',
      {
        title: "Set a module's mask",
        description:
          'Make a module instance apply only somewhere: its mask is the shapes (combined in order) times the depth ' +
          "range times the ranges measured on the module's input, feathered, inverted if asked, times opacity. Only the fields given change; " +
          'shapes, if given, replace the shapes (keep one with {type: "existing"}); clear removes the mask. For a ' +
          "local edit, mask a new instance (newInstance) rather than the photo's own. A new history entry; answers " +
          'the photo rendered and the mask (yellow where it applies).',
        inputSchema: z.object({
          id: Uuid.describe('The photo (version)'),
          module: z.string().describe('An instance id from get_photo, or a module kind (its first instance)'),
          newInstance: z.boolean().optional().describe('Add a new instance of the kind after the others, and mask it'),
          params: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("The instance's parameters to set too (as set_module)"),
          clear: z.boolean().optional().describe('Remove the mask: the instance applies everywhere'),
          shapes: z.array(ShapeInput).max(20).optional(),
          luminance: Range.optional().describe('EV from middle grey'),
          saturation: Range.optional().describe('0 grey, skin ≈ 0.5–0.7, blue sky ≈ 1'),
          hue: HueRange.optional(),
          red: Range.optional().describe('EV from middle grey'),
          green: Range.optional(),
          blue: Range.optional(),
          depth: Range.optional().describe(
            "Distance from the camera, from the photo's depth map: 0 its nearest part, 1 its farthest. Spatial, " +
              'not measured on the module input; estimated the first time a photo needs it (seconds). See it with ' +
              "view_photo's show (part depth, values). Not on multiple exposure",
          ),
          feather: z
            .number()
            .min(0)
            .max(0.25)
            .optional()
            .describe("Softens the whole mask's edges, in fractions of the frame's shorter side (0.02: a soft edge)"),
          edgeAware: z.boolean().optional().describe("The feathering follows the image's edges (snaps to the subject)"),
          invert: z.boolean().optional(),
          opacity: z.number().min(0).max(1).optional(),
          blend: z.enum(BLEND_MODES).optional(),
          source: z
            .boolean()
            .optional()
            .describe(
              'Glow and diffuse only: the mask selects what the module spreads from, not where it lands (light ' +
                'from the masked part glows past its edge; diffuse spreads the masked part over the rest). The ' +
                'blend mode is then unused',
            ),
          enabled: z.boolean().optional().describe('The mask on or off (off: the instance applies everywhere)'),
          images: z
            .enum(['both', 'render', 'mask', 'none'])
            .optional()
            .describe('What to answer with: the render and the mask (the default), one, or none'),
        }),
        annotations: { destructiveHint: false, openWorldHint: false },
      },
      handle(async ({ id, module, newInstance, params, clear, shapes, images, ...fields }) => {
        const placed = shapes?.some((sh) => sh.type !== 'existing' && sh.type !== 'mask');
        const frame =
          placed || fields.feather !== undefined ? await api.get<VersionFrame>(`/api/versions/${id}/frame`) : null;
        // The recipe's feather is in full-resolution pixels; agents give a fraction of the frame.
        if (fields.feather !== undefined)
          fields.feather = Math.round(fields.feather * Math.min(frame!.width, frame!.height));
        let measuredOn = '';
        let label = '';
        let masked = '';
        const outcome = await editRecipes(
          api,
          [id],
          () => label,
          (recipe) => {
            const resolved = resolveInstance(recipe, module, newInstance);
            const { kind, instanceId } = resolved;
            if (!MASKABLE_KINDS.includes(kind)) throw new ApiError(400, `${MODULE_TITLES[kind]} can't be masked`);
            if (fields.depth && kind === 'multipleExposure')
              throw new ApiError(400, "Multiple exposure's mask is made on the sensor, of this photo alone: no depth");
            if (fields.source && !SOURCE_MASK_KINDS.includes(kind))
              throw new ApiError(400, `Only glow and diffuse can mask their source, not ${MODULE_TITLES[kind]}`);
            masked = instanceId;
            measuredOn = inputOf(resolved.recipe, instanceId);
            let next = resolved.recipe;
            const what: string[] = [];
            if (params) {
              const known = Object.keys(defaultModuleParams[kind]);
              const unknown = Object.keys(params).filter((k) => !known.includes(k));
              if (unknown.length)
                throw new ApiError(400, `${MODULE_TITLES[kind]} has no parameter ${unknown.join(', ')}`);
              next = updateInstance(next, kind, instanceId, { enabled: true, params: params as never });
              what.push(...Object.entries(params).map(([k, v]) => changed(k, v)));
            }
            if (clear) {
              next = removeMask(next, instanceId);
              what.push('mask removed');
            } else {
              const patch: Partial<Mask> = {};
              for (const [key, value] of Object.entries(fields)) {
                if (value === undefined) continue;
                (patch as Record<string, unknown>)[key] = value;
                what.push(changed(key, value));
              }
              if (shapes) {
                const current = next.modules.find((m) => m.id === instanceId)?.mask;
                const all = { ...next.shapes };
                const drawn: DrawnShape[] = [];
                for (const sh of shapes) {
                  if (sh.type === 'existing') {
                    const was = current?.drawn.find((d) => d.shape === sh.shape);
                    if (!was) throw new ApiError(404, `No shape “${sh.shape}” in this mask (get_mask lists them)`);
                    drawn.push({ shape: sh.shape, op: sh.op ?? was.op });
                    continue;
                  }
                  if (sh.type === 'mask' && kind === 'multipleExposure')
                    throw new ApiError(400, "Multiple exposure's mask is made on the sensor: it can't reuse a mask");
                  if (sh.type === 'mask' && !rasterSources(next, instanceId).some((m) => m.id === sh.module))
                    throw new ApiError(
                      400,
                      `“${sh.module}” doesn't run before ${instanceId} (modules run in a fixed order by kind: ` +
                        `get_photo's runs), or can't be masked: a mask can only reuse the mask of one that runs earlier`,
                    );
                  const shapeId = freshShapeId(Object.keys(all));
                  all[shapeId] = toRecipeShape(frame!, sh as Exclude<AgentShape, { type: 'existing' }>);
                  drawn.push({ shape: shapeId, op: sh.op ?? 'union' });
                }
                next = { ...next, shapes: sortedShapes(all) };
                patch.drawn = drawn;
                what.push(`${shapes.length} shape${shapes.length === 1 ? '' : 's'}`);
              }
              next = updateMask(next, kind, instanceId, patch);
            }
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
            if (!clear && !set?.mask) problems.push(`${MODULE_TITLES[kind]} can't be masked here`);
            if (problems.length) throw new ApiError(400, problems.join('\n'));
            label = labelled(
              `${MODULE_TITLES[kind]}${newInstance ? ' (new instance)' : ''}: ${what.join(', ') || 'mask'}`,
            );
            return normalized;
          },
        );
        const answer = images ?? 'both';
        const outcomeOf = { ...editResult(outcome), module: masked, rangesRead: measuredOn };
        const result =
          answer === 'both' || answer === 'render' ? await afterEdit(api, [id], outcomeOf) : json(outcomeOf);
        if (clear || !outcome.edited.length || answer === 'render' || answer === 'none') return result;
        const overlay = await inspectView(api, id, {
          size: 640,
          overlay: { instance: masked, part: 'mask', values: false },
        })
          .then((img) => [{ type: 'text' as const, text: 'The mask (yellow where it applies):' }, img])
          .catch(() => []);
        return { ...result, content: [...result.content, ...overlay] };
      }),
    );
  }
}
