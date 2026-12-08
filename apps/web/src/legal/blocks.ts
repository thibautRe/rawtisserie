/** The blocks of the legal pages' Markdown (`markdown.tsx` draws them). */
export type Block = { kind: 'h1' | 'h2' | 'p'; text: string } | { kind: 'ul'; items: string[] };

/** The blocks of `source`. */
export function blocks(source: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  let list: string[] | null = null;
  const flush = () => {
    if (para.length) out.push({ kind: 'p', text: para.join(' ') });
    if (list) out.push({ kind: 'ul', items: list });
    para = [];
    list = null;
  };
  for (const line of source.split('\n')) {
    const heading = /^(#{1,2}) (.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (heading) {
      flush();
      out.push({ kind: heading[1] === '#' ? 'h1' : 'h2', text: heading[2]! });
    } else if (line.startsWith('- ')) {
      if (para.length) flush();
      (list ??= []).push(line.slice(2));
    } else if (list && line.startsWith('  ')) list[list.length - 1] += ` ${line.trim()}`;
    else para.push(line.trim());
  }
  flush();
  return out;
}
