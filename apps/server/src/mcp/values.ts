/**
 * Comparing what an agent sent with what the recipe kept (`normalize`), and history
 * labels that fit: small helpers of the edit tools.
 */

/** The history route takes labels this long at most. */
export const MAX_LABEL = 200;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Where `kept` differs from `sent` (normalised objects come back with their keys in
 * their own order, which doesn't count): the first path and both values, or null if
 * they're the same.
 */
export function difference(
  sent: unknown,
  kept: unknown,
  path = '',
): { path: string; sent: unknown; kept: unknown } | null {
  if (Array.isArray(sent) && Array.isArray(kept)) {
    if (sent.length !== kept.length) return { path, sent, kept };
    for (let i = 0; i < sent.length; i++) {
      const d = difference(sent[i], kept[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (isObject(sent) && isObject(kept)) {
    for (const key of new Set([...Object.keys(sent), ...Object.keys(kept)])) {
      const d = difference(sent[key], kept[key], path ? `${path}.${key}` : key);
      if (d) return d;
    }
    return null;
  }
  return Object.is(sent, kept) || sent === kept ? null : { path, sent, kept };
}

/** `label` with the agent's name after it, shortened (not the name) to fit `MAX_LABEL`. */
export function agentLabel(label: string, agent: string): string {
  const suffix = ` (${agent})`;
  const room = MAX_LABEL - suffix.length;
  return (label.length > room ? `${label.slice(0, room - 1).trimEnd()}…` : label) + suffix;
}
