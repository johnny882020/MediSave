/**
 * Development only: serves the app over an in-memory database loaded with the test fixtures,
 * for the Playwright walkthroughs that produce the documentation screenshots. Nothing is
 * written to disk. Never use this to run MediSave for real.
 *   PORT=3100 node test/fixture-server.ts
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { loadFixtures } from './fixtures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const db = new Db(':memory:');
loadFixtures(db);
const port = Number(process.env.PORT ?? 3100);
createApp(db, { staticDir: join(here, '../../web/dist') }).listen(port, () => console.log(`Fixture server (in memory, test data) on http://localhost:${port}`));
