/**
 * Online backup: `npm run backup [destination-dir]`. Uses SQLite VACUUM INTO, which is safe
 * while the server is running, then re-opens the copy and verifies the audit hash chain so a
 * damaged or tampered backup is caught at the time it is made. Records must be kept 6 years
 * (DSCSA §582(d)(1)(A)(ii)): keep backups off the server and test restores.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Db } from './db.ts';
import { verifyAuditChain } from './lib/audit.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(process.env.DATABASE_FILE ?? join(here, '../../data/medisave.db'));
const destDir = resolve(process.argv[2] ?? process.env.BACKUP_DIR ?? join(dirname(src), 'backups'));
mkdirSync(destDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dest = join(destDir, `medisave-${stamp}.db`);

const live = new DatabaseSync(src, { readOnly: true });
live.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
live.close();

const copy = new Db(dest);
const chain = verifyAuditChain(copy);
copy.close();
if (!chain.ok) {
  console.error(`Backup written to ${dest} but its audit chain is BROKEN at entry #${chain.firstBrokenId}: ${chain.problem}`);
  process.exit(2);
}
console.log(`Backup OK: ${dest} (${(statSync(dest).size / 1024).toFixed(0)} KB, ${chain.entries} audit entries, head ${chain.headHash.slice(0, 16)}…)`);
