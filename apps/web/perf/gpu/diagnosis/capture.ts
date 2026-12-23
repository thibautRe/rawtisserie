/**
 * The references `page.ts` compares with: recipes' passes compiled by the pipeline, the
 * CPU's bytes for them, and their probes' values on SwiftShader, which gives the CPU's bytes.
 */
import init, { Developer } from '@rawtisserie/pipeline/wasm';
import { type EditParams, defaultRecipe } from '@rawtisserie/pipeline';
import { CHECK_PIXELS, CHECK_WIDTH } from '../../../src/develop/gpu/check.ts';
import type { Description } from '../../../src/develop/gpu/description.ts';
import { fragmentSource } from '../../../src/develop/gpu/shader.ts';
import { curveCases, mixerCases, nudged } from '../parity.ts';
import { encode } from './file.ts';
import { BASICS, UNREACHED, probes } from './probes.ts';
import { type Chain, Runner } from './run.ts';

/** Which probes a page captures (one in `of`): each compiles a program, most of a second. */
type Part = { at: number; of: number };

declare global {
  interface Window {
    /** The references, encoded (`file.ts`); `recipe`: one more, on its own photo. */
    capture: (rawUrl: string, recipe: { rawUrl: string; params: EditParams } | null, part: Part) => Promise<string>;
  }
}

/** Every table a description names. */
function tableNames(v: unknown, names = new Set<string>()): Set<string> {
  if (!v || typeof v !== 'object') return names;
  if ('name' in v && 'key' in v) names.add(v.name as string);
  else for (const x of Object.values(v)) tableNames(x, names);
  return names;
}

/** `params`' pass: filmic through its table (the same settings a third time), or `exact`. */
function compiled(dev: Developer, name: string, params: EditParams, exact: boolean): Chain {
  const json = JSON.stringify(params);
  const render = (p: string) => dev.render(p, 64, 64, '{}').free();
  // Filmic's table goes with its settings: another render first leaves none.
  if (exact) render(JSON.stringify(nudged(params)));
  else for (let i = 0; i < 3; i++) render(json);
  const pass = dev.gpuPass(json);
  if (pass.refusal) throw new Error(`${name}: ${pass.refusal}`);
  const description = pass.description()!;
  const d = JSON.parse(description) as Description;
  if (d.output.kind === 'filmic' && !d.output.lut !== exact) throw new Error(`${name}: filmic's table`);
  const tables = Object.fromEntries([...tableNames(d)].map((n) => [n, pass.table(n)!]));
  const want = pass.renderOnCpu(CHECK_PIXELS, CHECK_WIDTH);
  pass.free();
  return { name, description, tables, want, probes: [] };
}

window.capture = async (rawUrl, recipe, part) => {
  await init();
  const open = async (url: string) => new Developer(new Uint8Array(await (await fetch(url)).arrayBuffer()));
  const dev = await open(rawUrl);
  const start = defaultRecipe(JSON.parse(dev.metadata()));
  const mixed = mixerCases(start).find((c) => c.name.endsWith('everything'))!.params;
  const all = curveCases(start, mixed).find((c) => c.name.endsWith('everything'))!.params;
  const chains = [
    compiled(dev, 'starting recipe, filmic exactly', start, true),
    compiled(dev, 'starting recipe', start, false),
    compiled(dev, 'every module', all, false),
  ];
  if (recipe) {
    const own = await open(recipe.rawUrl);
    chains.unshift(
      compiled(own, 'the photo reported, filmic exactly', recipe.params, true),
      compiled(own, 'the photo reported', recipe.params, false),
    );
  }
  const runner = new Runner();
  for (const c of chains) {
    const got = runner.frame(c);
    if (got.some((v, i) => v !== c.want[i])) throw new Error(`${c.name}: this GPU isn't the CPU's equal`);
    // A photo's own steps are the starting recipe's: only they are probed.
    if (c.name === 'every module') continue;
    c.probes = probes(fragmentSource(JSON.parse(c.description) as Description)).map((p, i) => {
      if (i % part.of !== part.at) return null;
      // One a statement can't take (before an else, say) doesn't compile: left out.
      try {
        const values = runner.probe(c, i, p.source);
        return values.every((v, k) => k % 4 !== 0 || v === UNREACHED) ? null : values;
      } catch {
        return null;
      }
    });
  }
  return encode({ chains, basics: part.at ? [] : BASICS.map((_, i) => runner.basic(i)) });
};
