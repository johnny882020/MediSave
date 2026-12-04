/** Production first start: the first administrator and the forced password change. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { bootstrapAdmin } from '../src/bootstrap.ts';
import { verifyAuditChain } from '../src/lib/audit.ts';

test('no users and no admin password: refuses to start with a clear message', () => {
  const db = new Db(':memory:');
  assert.throws(() => bootstrapAdmin(db, {}), /MEDISAVE_ADMIN_PASSWORD/);
  assert.throws(() => bootstrapAdmin(db, { MEDISAVE_ADMIN_PASSWORD: 'short' }), /must contain/);
  db.close();
});

test('first admin is created once, audited, and must change the temporary password', async () => {
  const db = new Db(':memory:');
  const env = { MEDISAVE_ADMIN_USERNAME: 'it.admin', MEDISAVE_ADMIN_PASSWORD: 'Temp-Passw0rd!x', MEDISAVE_ADMIN_NAME: 'IT Admin' };
  assert.equal(bootstrapAdmin(db, env), 'created');
  assert.equal(bootstrapAdmin(db, env), 'exists');
  assert.equal(verifyAuditChain(db).ok, true);

  const server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
  try {
    assert.equal((await call('POST', '/api/auth/login', { username: 'it.admin', password: env.MEDISAVE_ADMIN_PASSWORD })).status, 200);
    const me = await call('GET', '/api/auth/me');
    assert.equal(me.data.user.must_change_password, true);
    assert.equal((await call('GET', '/api/users')).status, 403, 'everything else is refused until the password is changed');
    assert.equal((await call('POST', '/api/auth/change-password', { current: env.MEDISAVE_ADMIN_PASSWORD, next: 'weak' })).status, 400);
    assert.equal((await call('POST', '/api/auth/change-password', { current: env.MEDISAVE_ADMIN_PASSWORD, next: 'My-Own-Secret-42' })).status, 200);
    assert.equal((await call('GET', '/api/users')).status, 200);
  } finally {
    server.close();
    db.close();
  }
});
