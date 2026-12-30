/**
 * Deleting an account (Settings, `DELETE /api/account`): everything of the user's goes,
 * files first, then the rows (the database cascades from `users`).
 *
 * - Photos: every version is trashed, then deleted for good as the trash does
 *   (`deleteForever`: renders, originals, focus maps, depth and sky maps, fast copies, kept denoise, the
 *   tags they had).
 * - Exports made on the server: their files (`deleteExports`).
 * - LUTs nobody else has: their tables (`collectLuts`).
 * - Uploads in progress: their rows go with the user, their files with the next sweep
 *   (`sweepUploads` removes files no upload refers to).
 *
 * The object store's archive (disaster recovery) keeps deleted originals for a while
 * longer, as it does for anything deleted: the privacy policy says how long.
 */
import type { FastifyBaseLogger } from 'fastify';
import { db, sql } from '../db.ts';
import { deleteExports } from '../exports/server.ts';
import { collectLuts } from '../luts/storage.ts';
import { deleteForever } from '../photos/trash.ts';

export async function deleteAccount(userId: string, log?: FastifyBaseLogger): Promise<void> {
  const exports = (await db.query(sql`SELECT id FROM exports WHERE owner_id = ${userId}`)) as { id: string }[];
  await deleteExports(exports);
  await db.query(sql`
    UPDATE versions v SET trashed_at = coalesce(v.trashed_at, now()), trashed_via = coalesce(v.trashed_via, 'app')
    FROM photos p WHERE p.id = v.photo_id AND p.owner_id = ${userId}`);
  await deleteForever(sql`p.owner_id = ${userId}`, log);
  await db.query(sql`DELETE FROM users WHERE id = ${userId}`);
  await collectLuts(db);
}
