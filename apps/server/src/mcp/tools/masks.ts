/** Masks: the agents' tools (see `../tools.ts`). */
/**
 * The MCP server's tools (roadmap 8.17), by scope: `read`, `curate`, `edit` and `delete`.
 * Each goes through the app's routes as the token's user (`Api`): the same queries,
 * checks and limits as the app's requests. Results are JSON text (and images, as JPEG).
 */
import { type VersionFrame } from '@rawtisserie/api';
import {
  BLEND_MODES,
  type MaskPart,
  MASKABLE_KINDS,
  SOURCE_MASK_KINDS,
  MODULE_TITLES,
  type Mask,
  defaultModuleParams,
  freshShapeId,
  maskPart,
  normalizeEditParams,
  rasterSources,
  removeMask,
  sortedShapes,
  updateInstance,
  updateMask,
} from '@rawtisserie/pipeline';
import { z } from 'zod';
import { ApiError } from '../api.ts';
import { toAgentShape, toRecipeShape } from '../masks.ts';
import { difference } from '../values.ts';
import {
  Uuid,
  PartInput,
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
        const { parts, ...rest } = m.mask;
        const read = parts.flatMap(({ op, invert, opacity, ...p }): object[] => {
          const how = { op, invert, opacity };
          if (p.kind === 'raster') return [{ type: 'mask', module: p.source, ...how }];
          if (p.kind !== 'shape') return [{ type: p.kind, range: p.range, ...how }];
          const shape = recipe.shapes?.[p.shape];
          return shape ? [{ ...toAgentShape(frame, p.shape, shape), op, invert }] : [];
        });
        const feather = Math.round((rest.feather / Math.min(frame.width, frame.height)) * 1e4) / 1e4;
        return json({
          module: m.id,
          rangesRead: inputOf(recipe, m.id),
          mask: { ...rest, feather, parts: read },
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
          'Make a module instance apply only somewhere. Its mask is a list of parts (shapes placed in the frame, ' +
          "ranges measured on the module's input, the photo's depth or sky, an earlier module's mask), each combined in " +
          'order with what the parts before it give (union, intersection, difference, exclusion), then feathered, ' +
          'inverted if asked, times opacity. Shape, then a luminance range: the shape where the luminance is in range. ' +
          'Only the fields given change; parts, if given, replace the parts (keep a shape with {type: "existing"}); ' +
          'clear removes the mask. For a ' +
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
          parts: z.array(PartInput).max(24).optional(),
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
      handle(async ({ id, module, newInstance, params, clear, parts, images, ...fields }) => {
        const placed = parts?.some((p) => p.type === 'ellipse' || p.type === 'gradient' || p.type === 'polygon');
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
            if (parts?.some((p) => p.type === 'depth' || p.type === 'sky') && kind === 'multipleExposure')
              throw new ApiError(
                400,
                "Multiple exposure's mask is made on the sensor, of this photo alone: no depth or sky",
              );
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
              if (parts) {
                const current = next.modules.find((m) => m.id === instanceId)?.mask;
                const all = { ...next.shapes };
                const list: MaskPart[] = [];
                for (const p of parts) {
                  // A shape's opacity is the shape's own (as the app shows it).
                  const opacity = 'opacity' in p ? p.opacity : undefined;
                  const how = (part: MaskPart): MaskPart => ({
                    ...part,
                    op: p.op ?? part.op,
                    invert: p.invert ?? part.invert,
                    opacity: part.kind === 'shape' ? part.opacity : (opacity ?? part.opacity),
                  });
                  switch (p.type) {
                    case 'existing': {
                      const was = current?.parts.find((d) => d.kind === 'shape' && d.shape === p.shape);
                      if (!was) throw new ApiError(404, `No shape “${p.shape}” in this mask (get_mask lists them)`);
                      list.push(how(was));
                      break;
                    }
                    case 'mask':
                      if (kind === 'multipleExposure')
                        throw new ApiError(
                          400,
                          "Multiple exposure's mask is made on the sensor: it can't reuse a mask",
                        );
                      if (!rasterSources(next, instanceId).some((m) => m.id === p.module))
                        throw new ApiError(
                          400,
                          `“${p.module}” doesn't run before ${instanceId} (modules run in a fixed order by kind: ` +
                            `get_photo's runs), or can't be masked: a mask can only reuse the mask of one that runs earlier`,
                        );
                      list.push(how(maskPart({ kind: 'raster', source: p.module })));
                      break;
                    case 'ellipse':
                    case 'gradient':
                    case 'polygon': {
                      const shapeId = freshShapeId(Object.keys(all));
                      const { op: _op, invert: _invert, ...shape } = p;
                      all[shapeId] = toRecipeShape(frame!, shape);
                      list.push(how(maskPart({ kind: 'shape', shape: shapeId })));
                      break;
                    }
                    default:
                      list.push(how(maskPart({ kind: p.type, range: p.range })));
                  }
                }
                next = { ...next, shapes: sortedShapes(all) };
                patch.parts = list;
                what.push(`${parts.length} part${parts.length === 1 ? '' : 's'}`);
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
