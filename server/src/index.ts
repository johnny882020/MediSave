import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { Db } from './db.ts';
import { createApp } from './app.ts';
import { bootstrapAdmin } from './bootstrap.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dbFile = resolve(process.env.DATABASE_FILE ?? join(here, '../../data/medisave.db'));
const port = Number(process.env.PORT ?? 3000);

const db = new Db(dbFile);
// The database starts empty and holds only what users enter. On the very first start, the
// first administrator is created from environment variables (see bootstrap.ts).
try {
  if (bootstrapAdmin(db) === 'created') console.log('Created the first administrator. Sign in and choose a new password.');
} catch (e) {
  console.error((e as Error).message);
  db.close();
  process.exit(1);
}

const app = createApp(db, { staticDir: resolve(process.env.STATIC_DIR ?? join(here, '../../web/dist')) });
const server = app.listen(port, () => {
  console.log(`MediSave listening on http://localhost:${port} (database: ${dbFile})`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
