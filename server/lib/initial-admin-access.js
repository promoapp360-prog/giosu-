'use strict';
const crypto = require('crypto');
const { bad } = require('./http');

function passwordValue(value, min = 1) {
  if (typeof value !== 'string' || value.length < min) throw bad(`Password: minimo ${min} caratteri`);
  if (value.length > 200) throw bad('Password: massimo 200 caratteri');
  return value;
}

// Recovery is limited to the seeded owner before their first login.
// A row lock prevents concurrent requests from consuming this twice.
async function recoverInitialAdmin({ db, auth, tenant, username, password, secret }) {
  if (tenant.slug !== (process.env.DEFAULT_TENANT || 'gio-parrucchieri') || !secret || secret.length > 200) return null;
  if (username && username.toLowerCase() !== 'gio-admin') return null;
  const digest = value => crypto.createHash('sha256').update(value).digest();
  if (!crypto.timingSafeEqual(digest(password), digest(secret))) return null;
  return db.tx(async c => {
    const u = await c.one(
      `SELECT * FROM users WHERE tenant_id=$1 AND username=$2 FOR UPDATE`,
      [tenant.id, 'gio-admin']);
    if (!u || !u.active || u.role !== 'admin' || u.last_login_at ||
        (u.locked_until && new Date(u.locked_until) > new Date())) return null;
    // Never recover an account which has already logged in, even if its
    // last_login_at was subsequently cleared.
    const previous = await c.one(
      `SELECT id FROM audit_log WHERE tenant_id=$1 AND user_id=$2 AND action IN ('login','initial_admin_recovered') LIMIT 1`,
      [tenant.id, u.id]);
    if (previous) return null;
    await c.query(
      `UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1`,
      [u.id, auth.hashPassword(password)]);
    await c.query(
      `INSERT INTO audit_log(tenant_id, user_id, action) VALUES ($1,$2,'initial_admin_recovered')`,
      [tenant.id, u.id]);
    return u;
  });
}

module.exports = { passwordValue, recoverInitialAdmin };
