import { deleteExpiredSessions } from './auth/sessions.ts';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { collectLuts } from './luts/storage.ts';
import { migrate } from './migrate.ts';
import { startOAuthSweep } from './oauth/clients.ts';
import { startKeptSweep } from './photos/keptDenoise.ts';
import { startTrashPurge } from './photos/trash.ts';
import { startUploadSweep } from './photos/uploads.ts';

if (config.migrateOnStart) await migrate(db);

const { app, renderQueue, embeddings, transfers, exports } = await buildApp();
renderQueue.start();
await renderQueue.enqueuePending();
// Versions rendered but not embedded yet (all of them the first time, or for a new model).
embeddings.start();
await deleteExpiredSessions();
await collectLuts(db);
startTrashPurge(app.log);
startUploadSweep(app.log);
startKeptSweep(app.log);
startOAuthSweep(app.log);
// Transfers to other instances that were running when the server stopped, and links
// (instances kept in step) on their timer.
transfers.kick();
transfers.startLinks();
// Exports that were running, and the sweep of expired ones.
exports.start();

await app.listen({ port: config.port, host: config.host });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await db.dispose();
    process.exit(0);
  });
}
