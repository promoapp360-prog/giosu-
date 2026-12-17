'use strict';
const db = require('../lib/db');
const H = require('../lib/http');
const auth = require('../lib/auth');
const U = require('../lib/util');
const notifications = require('../lib/notifications');
const { passwordValue, recoverInitialAdmin } = require('../lib/initial-admin-access');

const loginLimiter = H.rateLimiter({ windowMs: 15 * 60000, max: 20 });

// L'accesso con la sola password non ha un account su cui contare i tentativi falliti:
// li contiamo per indirizzo, con la stessa soglia del blocco account (8 errori, 15 minuti).
const PASSWORD_ONLY_MAX_FAILS = 8, PASSWORD_ONLY_WINDOW_MS = 15 * 60000;
const passwordOnlyFails = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of passwordOnlyFails) if (v.reset < now) passwordOnlyFails.delete(k); }, PASSWORD_ONLY_WINDOW_MS).unref();
// L'indirizzo arriva dall'intestazione X-Forwarded-For, che chi si collega puo' falsificare:
// per questo c'e' anche un tetto per salone, indipendente dall'indirizzo. E' alto (100 errori in
// 15 minuti) per non toccare chi sbaglia per distrazione, ma limita un attacco a tentativi casuali.
const PASSWORD_ONLY_TENANT_MAX_FAILS = 100;
function failKey(kind, id) { return `${kind}:${id}`; }
function overLimit(key, max) {
  const e = passwordOnlyFails.get(key);
  return !!e && e.reset >= Date.now() && e.n >= max;
}
function countFail(key) {
  const now = Date.now();
  let e = passwordOnlyFails.get(key);
  if (!e || e.reset < now) { e = { n: 0, reset: now + PASSWORD_ONLY_WINDOW_MS }; passwordOnlyFails.set(key, e); }
  e.n++;
}
function passwordOnlyBlocked(tenantId, ip) {
  return overLimit(failKey('ip', `${tenantId}:${ip}`), PASSWORD_ONLY_MAX_FAILS) || overLimit(failKey('tenant', tenantId), PASSWORD_ONLY_TENANT_MAX_FAILS);
}
function passwordOnlyFailed(tenantId, ip) {
  countFail(failKey('ip', `${tenantId}:${ip}`));
  countFail(failKey('tenant', tenantId));
}

module.exports = function (r) {
  r.post('/api/auth/login', async (req, res) => {
    loginLimiter(req.ip);
    const b = await H.parseJson(req);
    const username = b.username === undefined ? null : U.str(b.username, { required: true, max: 100, name: 'Utente' });
    const password = passwordValue(b.password);
    if (!username && passwordOnlyBlocked(req.tenant.id, req.ip)) throw new H.HttpError(429, 'Troppi tentativi errati. Riprova tra 15 minuti.');
    const candidates = username
      ? [await db.one('SELECT * FROM users WHERE tenant_id=$1 AND (lower(username)=lower($2) OR lower(email)=lower($2))', [req.tenant.id, username])]
      : await db.many('SELECT * FROM users WHERE tenant_id=$1 AND active=true', [req.tenant.id]);
    const matches = candidates.filter(u => u?.active && auth.verifyPassword(password, u.password_hash));
    if (matches.length > 1) throw new H.HttpError(409, 'Questa password è associata a più account. Imposta password diverse per ciascun utente.');
    const u = matches[0] || await recoverInitialAdmin({
      db, auth, tenant: req.tenant, username, password, secret: process.env.ADMIN_PASSWORD,
    });
    if (!u || (u.locked_until && new Date(u.locked_until) > new Date())) {
      if (username && candidates[0]) await db.query(`UPDATE users SET failed_logins=failed_logins+1,
                               locked_until = CASE WHEN failed_logins+1 >= 8 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id=$1`, [candidates[0].id]);
      if (!username) passwordOnlyFailed(req.tenant.id, req.ip);
      await db.query('INSERT INTO audit_log(tenant_id, action, data, ip) VALUES ($1,$2,$3,$4)', [req.tenant.id, 'login_failed', { username }, req.ip]);
      if (u?.locked_until) throw new H.HttpError(429, 'Account temporaneamente bloccato per troppi tentativi. Riprova tra 15 minuti.');
      throw new H.HttpError(401, 'Credenziali non valide');
    }
    if (!username) passwordOnlyFails.delete(failKey('ip', `${req.tenant.id}:${req.ip}`));
    await db.query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [u.id]);
    await auth.createSession(res, u, req);
    await db.query('INSERT INTO audit_log(tenant_id, user_id, action, ip) VALUES ($1,$2,$3,$4)', [req.tenant.id, u.id, 'login', req.ip]);
    return { ok: true };
  });

  r.post('/api/auth/logout', async (req, res) => {
    await auth.destroySession(req, res);
    return { ok: true };
  });

  r.get('/api/auth/me', async req => {
    if (!req.user) throw new H.HttpError(401, 'Accesso richiesto');
    const perms = auth.PERMS[req.user.role];
    return {
      user: { ...req.user, role_label: auth.ROLE_LABELS[req.user.role] },
      permissions: perms,
      tenant: { id: req.tenant.id, name: req.tenant.name, slug: req.tenant.slug, brand: req.tenant.settings.brand, modules: req.tenant.modules, is_demo: req.tenant.is_demo },
      providers: auth.can(req.user,'notifications.manage') ? notifications.providers() : auth.can(req.user,'cash.use') ? {email:notifications.providers().email} : {},
    };
  });

  r.post('/api/auth/password', async req => {
    auth.require(req.user, 'account.password','dashboard.view');
    const b = await H.parseJson(req);
    const u = await db.one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!auth.verifyPassword(String(b.current || ''), u.password_hash)) throw H.bad('Password attuale errata');
    const np = passwordValue(b.password, 5);
    await db.query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, auth.hashPassword(np)]);
    await db.query('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    return { ok: true, relogin: true };
  });
};
