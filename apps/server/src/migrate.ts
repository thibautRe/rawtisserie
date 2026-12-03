import { applyMigrations } from '@databases/pg-migrations';
import { type ConnectionPool, sql } from '@databases/pg';
import { fileURLToPath } from 'node:url';

const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));

/** Held while migrating (any number, the same everywhere): `pg_advisory_lock`'s key. */
const MIGRATION_LOCK = 7_243_118_901;

/**
 * Apply the migrations not applied yet. One at a time across processes: the server's
 * tests that need a database run in parallel on the same one (CI's is new, so each
 * would apply them all at once), as might two servers starting together. The lock is
 * held on a connection of its own while the migrations run on others.
 */
export async function migrate(connection: ConnectionPool): Promise<void> {
  await connection.task(async (locked) => {
    await locked.query(sql`SELECT pg_advisory_lock(${MIGRATION_LOCK})`);
    try {
      await applyMigrations({ connection, migrationsDirectory });
    } finally {
      await locked.query(sql`SELECT pg_advisory_unlock(${MIGRATION_LOCK})`);
    }
  });
}
