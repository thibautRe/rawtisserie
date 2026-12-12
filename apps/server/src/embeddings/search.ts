/**
 * Search by description (roadmap 8.16): the versions a query describes, by comparing its
 * embedding with theirs (`queue.ts`) in the database.
 *
 * Every version gets a score; what counts as a match is relative to the query: SigLIP's
 * scores for a description that fits nothing in the library (a file name, a person's
 * name) stay close to their median over the library, while those of photos it does
 * describe stand out above it. So a version matches when its score is `MARGIN` above
 * the query's median over the owner's library. Tuned on a library of 746 family photos
 * against its tags (2026-12-12): file names, people's names and gibberish match 0–5
 * photos, "a gingerbread house" 13 of its 14 tagged, in English and in French.
 */
import { sql, type SQLQuery } from '@databases/pg';
import { db } from '../db.ts';
import { EMBEDDING_MODEL, embedText, embeddingsAvailable, vectorLiteral } from './model.ts';

/** How far above the query's median score a version must be to match. */
export const MARGIN = 0.045;
/** Shorter text describes nothing (and every word starts with it). */
const MIN_LENGTH = 3;
/** Queries' vectors kept, the most recently used. */
const VECTORS = 500;
/** How long a query's median over a library is kept: it moves only as photos come and go. */
const MEDIAN_MS = 60_000;

/** What a description search compares versions with: the query's vector, and the score to reach. */
export interface Described {
  vector: string;
  min: number;
}

const vectors = new Map<string, Promise<string>>();
/** Searches by owner and query, as they're made (the facets ask for one five times at once). */
const searches = new Map<string, { search: Promise<Described | null>; at: number }>();
/** The same, once made: for the order (`lastDescribedSearch`), which can't wait. */
const made = new Map<string, Described | null>();

const normalised = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

/** Keep `map` to `max` entries, the most recently set. */
function bounded<K, V>(map: Map<K, V>, key: K, value: V, max = VECTORS) {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value!);
}

function queryVector(text: string): Promise<string> {
  const vector = vectors.get(text) ?? embedText(text).then(vectorLiteral);
  vector.catch(() => vectors.delete(text));
  bounded(vectors, text, vector);
  return vector;
}

/** A version's score for `vector`, in `version_embeddings e`. */
const score = (vector: string) => sql`-(e.embedding <#> ${vector}::halfvec)`;

async function search(ownerId: string, query: string): Promise<Described | null> {
  const vector = await queryVector(query);
  const [row] = await db.query(sql`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ${score(vector)}) AS median
    FROM version_embeddings e JOIN versions v ON v.id = e.version_id JOIN photos p ON p.id = v.photo_id
    WHERE p.owner_id = ${ownerId} AND v.trashed_at IS NULL AND e.model = ${EMBEDDING_MODEL}`);
  const median = row?.median as number | null | undefined;
  return median == null ? null : { vector, min: median + MARGIN };
}

/**
 * The search for `text` by description in `ownerId`'s library, or null: no model, text
 * too short, nothing embedded yet, or the model failed (then searches match text only).
 */
export async function describedSearch(ownerId: string, text: string): Promise<Described | null> {
  const query = normalised(text);
  if (!embeddingsAvailable() || query.length < MIN_LENGTH) return null;
  const key = `${ownerId}\n${query}`;
  let cached = searches.get(key);
  if (!cached || Date.now() - cached.at >= MEDIAN_MS) {
    cached = { search: search(ownerId, query), at: Date.now() };
    bounded(searches, key, cached);
  }
  try {
    const value = await cached.search;
    bounded(made, key, value);
    return value;
  } catch (err) {
    searches.delete(key);
    process.emitWarning(`search by description failed, text only: ${(err as Error).message}`);
    return null;
  }
}

/** The last search for `text` in `ownerId`'s library (`describedSearch`, awaited before), for its order. */
export function lastDescribedSearch(ownerId: string, text: string): Described | null {
  return made.get(`${ownerId}\n${normalised(text)}`) ?? null;
}

/** The version (`v`) is described by the search: a condition. */
export const describedBy = (search: Described): SQLQuery => sql`EXISTS (
  SELECT 1 FROM version_embeddings e
  WHERE e.version_id = v.id AND e.model = ${EMBEDDING_MODEL} AND ${score(search.vector)} >= ${search.min})`;

/** How well the search describes the version (`v`), null without an embedding: to sort by. */
export const describedScore = (search: Described): SQLQuery => sql`(
  SELECT ${score(search.vector)} FROM version_embeddings e WHERE e.version_id = v.id AND e.model = ${EMBEDDING_MODEL})`;
