/**
 * Merging what another instance sends over what a version has here (roadmap 8.24): a
 * three-way merge against what both last agreed on (`versions.origin_patch`, or
 * `sent_versions.patch` for a version of one's own coming back). A field the other side
 * changed since takes its value; one changed here keeps this side's; tags merge as sets,
 * each added or removed on either side. Without anything agreed yet, what's sent wins,
 * as it always did.
 */

/** A version's fields as they travel: `SentVersion.patch`'s, and `collection` (a path of names). */
export type Shared = Record<string, unknown>;

/** A value as compared: dates as ISO strings, floats as stored (double precision, rounded). */
function canon(value: unknown): string {
  if (value === undefined) return 'undefined';
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v === 'number' && !Number.isInteger(v)) return Number(v.toPrecision(12));
    return v;
  });
}

/** Whether two JSON values are the same, whatever their keys' order (jsonb keeps its own). */
export function sameJson(a: unknown, b: unknown): boolean {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([, x]) => x !== undefined)
              .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
              .map(([k, x]) => [k, sorted(x)]),
          )
        : v;
  return canon(sorted(a)) === canon(sorted(b));
}

/** A value as it's kept and compared (`Date`s become ISO strings, as JSON keeps them). */
export function shareable(shared: Shared): Shared {
  return JSON.parse(JSON.stringify(shared)) as Shared;
}

/**
 * Tags after both sides' changes since `base`: those here, without those the other side
 * removed, with those it added. Sorted, as versions keep them.
 */
export function mergeTags(base: readonly string[], here: readonly string[], sent: readonly string[]): string[] {
  const removed = new Set(base.filter((t) => !sent.includes(t)));
  const added = sent.filter((t) => !base.includes(t));
  // By UTF-16 code units, as versions keep them (not by locale).
  return [...new Set([...here.filter((t) => !removed.has(t)), ...added])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * `sent` merged over `here` against `base` (what both last agreed on; null: nothing yet,
 * `sent` wins). Only `sent`'s fields: what it doesn't carry stays as it is.
 */
export function mergeShared(base: Shared | null, here: Shared, sent: Shared): Shared {
  if (!base) return { ...sent };
  const out: Shared = {};
  for (const [key, value] of Object.entries(sent)) {
    if (value === undefined) continue;
    if (key === 'tags' && Array.isArray(value)) {
      const list = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);
      out.tags = Array.isArray(base.tags) ? mergeTags(list(base.tags), list(here.tags), list(value)) : value;
      continue;
    }
    // Not in what was agreed (a field added since): as sent.
    const changedHere = key in base && canon(here[key]) !== canon(base[key]);
    out[key] = changedHere ? here[key] : value;
  }
  return out;
}
