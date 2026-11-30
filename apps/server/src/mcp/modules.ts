/**
 * What an agent reads about a module kind's parameters before setting them: their
 * declaration in `ModuleParams` (`packages/pipeline/src/params.ts`), whose comments give
 * each one's meaning, unit and range, with the types it names that the file declares.
 * Read from the source, so it can't drift from the parameters.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ModuleKind } from '@rawtisserie/pipeline';

let source: string | null = null;
const paramsSource = () =>
  (source ??= readFileSync(
    fileURLToPath(new URL('./params.ts', import.meta.resolve('@rawtisserie/pipeline'))),
    'utf8',
  ));

/** The member `kind` of `ModuleParams`, with the comment before it. */
function member(src: string, kind: ModuleKind): string | null {
  const start = src.indexOf('export interface ModuleParams {');
  const end = src.indexOf('\n}\n', start);
  const lines = src.slice(start, end).split('\n');
  const at = lines.findIndex((l) => l.startsWith(`  ${kind}:`));
  if (at < 0) return null;
  let from = at;
  // Its comment, if any.
  if (lines[at - 1]?.trim() === '*/') while (from > 0 && !lines[from - 1]!.trimStart().startsWith('/**')) from--;
  if (from !== at) from--;
  let to = at;
  if (lines[at]!.trimEnd().endsWith('{')) while (to < lines.length && lines[to] !== '  };') to++;
  return lines
    .slice(from, to + 1)
    .map((l) => l.slice(2))
    .join('\n');
}

/** The top-level declaration of `name` in the file (with its comment), if it has one. */
function declaration(src: string, name: string): string | null {
  const match = new RegExp(`^export (?:interface|type|const) ${name}\\b`, 'm').exec(src);
  if (!match) return null;
  let start = match.index;
  const before = src.slice(0, start);
  if (before.endsWith('*/\n')) start = before.lastIndexOf('/**');
  const rest = src.slice(match.index);
  const close = rest.startsWith('export interface') ? rest.indexOf('\n}\n') + 2 : rest.indexOf(';\n') + 1;
  return src.slice(start, match.index + close).trim();
}

/** `kind`'s parameters described: its member of `ModuleParams` and the types it uses. */
export function describeModule(kind: ModuleKind): string {
  const src = paramsSource();
  const own = member(src, kind);
  if (!own) return `No description of ${kind}.`;
  // The recipe's own types: the whole of it, not this kind's.
  const named = new Set<string>(['ModuleParams', 'ModuleKind', 'ModuleInstance', 'EditParams']);
  const add = (text: string) => {
    for (const [, name] of text.matchAll(/\b([A-Z][A-Za-z0-9_]+)\b/g)) {
      if (named.has(name!)) continue;
      const decl = declaration(src, name!);
      if (!decl) continue;
      named.add(name!);
      found.push(decl);
      // The constants a type is made of (`(typeof GLOW_SHAPES)[number]`).
      for (const [, constant] of decl.matchAll(/typeof ([A-Z_]+)/g)) {
        const c = declaration(src, constant!);
        if (c && !named.has(constant!)) {
          named.add(constant!);
          found.push(c);
        }
      }
      add(decl);
    }
  };
  const found: string[] = [];
  add(own);
  return [own, ...found].join('\n\n');
}
