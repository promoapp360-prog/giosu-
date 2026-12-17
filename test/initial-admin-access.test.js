'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { passwordValue, recoverInitialAdmin } = require('../server/lib/initial-admin-access');

function fixture(overrides = {}, previous = null) {
  const user = { id: 7, tenant_id: 3, username: 'gio-admin', role: 'admin', active: true, last_login_at: null, locked_until: null, ...overrides };
  const writes = [];
  let reads = 0;
  const db = { tx: async fn => fn({
    one: async (sql, params) => {
      if (sql.includes('FROM users')) {
        assert.match(sql, /FOR UPDATE/);
        assert.deepEqual(params, [3, 'gio-admin']);
        return user;
      }
      return previous;
    },
    query: async (sql, params) => {
      writes.push({ sql, params });
      if (sql.startsWith('UPDATE users')) user.last_login_at = new Date();
    },
  }) };
  const originalTx = db.tx;
  db.tx = async fn => { reads++; return originalTx(fn); };
  return {
    args: { db, auth: { hashPassword: p => `test-hash:${p}` }, tenant: { id: 3, slug: 'gio-parrucchieri' }, username: null, password: 'test-recovery-password', secret: 'test-recovery-password' },
    writes, reads: () => reads,
  };
}

test('password validation preserves spaces and rejects non-string or invalid lengths', () => {
  assert.equal(passwordValue(' pass word '), ' pass word ');
  for (const value of [null, undefined, {}, 123, '', 'a'.repeat(201)]) {
    assert.throws(() => passwordValue(value), { status: 400 });
  }
  assert.throws(() => passwordValue('abcd', 5), { status: 400 });
});

test('seeded owner can recover once using the configured secret', async () => {
  const f = fixture();
  const u = await recoverInitialAdmin(f.args);
  assert.equal(u.id, 7);
  assert.equal(f.writes.length, 2);
  assert.match(f.writes[0].sql, /password_hash/);
  assert.match(f.writes[1].sql, /initial_admin_recovered/);
  assert.equal(await recoverInitialAdmin(f.args), null);
  assert.equal(f.writes.length, 2);
});

test('wrong secrets, tenants and usernames never reach the recovery transaction', async () => {
  for (const change of [
    { secret: undefined }, { password: 'wrong' },
    { tenant: { id: 3, slug: 'other-salon' } }, { username: 'other-user' },
  ]) {
    const f = fixture();
    assert.equal(await recoverInitialAdmin({ ...f.args, ...change }), null);
    assert.equal(f.reads(), 0);
    assert.equal(f.writes.length, 0);
  }
});

test('inactive, locked, non-admin or previously used accounts cannot recover', async () => {
  for (const overrides of [
    { active: false }, { role: 'manager' },
    { locked_until: new Date(Date.now() + 60000) }, { last_login_at: new Date() },
  ]) {
    const f = fixture(overrides);
    assert.equal(await recoverInitialAdmin(f.args), null);
    assert.equal(f.writes.length, 0);
  }
  const f = fixture({}, { id: 1 });
  assert.equal(await recoverInitialAdmin(f.args), null);
  assert.equal(f.writes.length, 0);
});

test('password-only login recovers, then accepts the saved password without repeating recovery', async () => {
  const { Readable } = require('node:stream');
  const { Router } = require('../server/lib/http');
  const user = { id: 7, tenant_id: 3, username: 'gio-admin', role: 'admin', active: true,
    password_hash: 'hash:old-password', last_login_at: null };
  const writes = [];
  let sessions = 0;
  const client = {
    one: async sql => sql.includes('FROM users') ? user : null,
    query: async (sql, params) => {
      writes.push(sql);
      if (sql.startsWith('UPDATE users SET password_hash')) user.password_hash = params[1];
      if (sql.startsWith('UPDATE users')) user.last_login_at = new Date();
    },
  };
  const replacements = {
    '../server/lib/db': { ...client, many: async () => [user], tx: fn => fn(client) },
    '../server/lib/auth': {
      verifyPassword: (p, stored) => stored === `hash:${p}`,
      hashPassword: p => `hash:${p}`,
      createSession: async () => { sessions++; },
    },
    '../server/lib/notifications': {},
  };
  const restore = Object.entries(replacements).map(([path, exports]) => {
    const id = require.resolve(path), old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    return () => { if (old) require.cache[id] = old; else delete require.cache[id]; };
  });
  const oldSecret = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD = ' test-bootstrap-password ';
  const routeId = require.resolve('../server/routes/auth');
  delete require.cache[routeId];
  try {
    const router = new Router();
    require('../server/routes/auth')(router);
    const handler = router.match('POST', '/api/auth/login').handlers[0];
    const login = password => {
      const req = Readable.from([Buffer.from(JSON.stringify({ password }))]);
      Object.assign(req, { ip: 'isolated-test-ip', tenant: { id: 3, slug: 'gio-parrucchieri' } });
      return handler(req, {});
    };
    await assert.rejects(login('wrong'), { status: 401 });
    assert.equal(sessions, 0);
    assert.deepEqual(await login(' test-bootstrap-password '), { ok: true });
    assert.equal(sessions, 1);
    assert.deepEqual(await login(' test-bootstrap-password '), { ok: true });
    assert.equal(sessions, 2);
    assert.equal(writes.filter(sql => sql.includes("'initial_admin_recovered'")).length, 1);
    // A subsequent in-panel password change cannot be bypassed by the Secret.
    user.password_hash = 'hash:new-password';
    await assert.rejects(login(' test-bootstrap-password '), { status: 401 });
    assert.deepEqual(await login('new-password'), { ok: true });
  } finally {
    if (oldSecret === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = oldSecret;
    delete require.cache[routeId];
    restore.reverse().forEach(fn => fn());
  }
});

test('password-only login: blocco per indirizzo e tetto per salone anche cambiando indirizzo', async () => {
  const { Readable } = require('node:stream');
  const { Router } = require('../server/lib/http');
  const user = { id: 7, tenant_id: 3, username: 'gio-admin', role: 'admin', active: true, password_hash: 'hash:giusta' };
  const client = { one: async () => null, query: async () => {} };
  const replacements = {
    '../server/lib/db': { ...client, many: async () => [user], tx: fn => fn(client) },
    '../server/lib/auth': { verifyPassword: (p, stored) => stored === `hash:${p}`, hashPassword: p => `hash:${p}`, createSession: async () => {} },
    '../server/lib/notifications': {},
  };
  const restore = Object.entries(replacements).map(([path, exports]) => {
    const id = require.resolve(path), old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    return () => { if (old) require.cache[id] = old; else delete require.cache[id]; };
  });
  const oldSecret = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  const routeId = require.resolve('../server/routes/auth');
  delete require.cache[routeId];
  try {
    const router = new Router();
    require('../server/routes/auth')(router);
    const handler = router.match('POST', '/api/auth/login').handlers[0];
    const login = (password, ip, tenantId = 3) => {
      const req = Readable.from([Buffer.from(JSON.stringify({ password }))]);
      Object.assign(req, { ip, tenant: { id: tenantId, slug: 'gio-parrucchieri' } });
      return handler(req, {});
    };
    // Indirizzo singolo: 8 errori, poi bloccato anche con la password giusta; gli altri indirizzi entrano.
    for (let i = 0; i < 8; i++) await assert.rejects(login('sbagliata', 'ip-a'), { status: 401 });
    await assert.rejects(login('giusta', 'ip-a'), { status: 429 });
    assert.deepEqual(await login('giusta', 'ip-b'), { ok: true });
    // Indirizzo cambiato a ogni tentativo: dopo 100 errori in totale il salone blocca l'accesso con sola password.
    for (let i = 0; i < 92; i++) await assert.rejects(login('sbagliata', `ip-falso-${i}`), { status: 401 });
    await assert.rejects(login('giusta', 'ip-nuovo'), { status: 429 });
    // Un altro salone non ne risente.
    await assert.rejects(login('sbagliata', 'ip-nuovo', 4), { status: 401 });
  } finally {
    if (oldSecret === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = oldSecret;
    delete require.cache[routeId];
    restore.reverse().forEach(fn => fn());
  }
});
