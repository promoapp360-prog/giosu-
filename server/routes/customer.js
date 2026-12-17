'use strict';
const db = require('../lib/db'), H = require('../lib/http'), U = require('../lib/util'), auth = require('../lib/auth');
const access = require('../lib/customer-access'), booking = require('../lib/booking'), hooks = require('../lib/hooks');
const publicApi = require('./public-api');
const loginLimit = H.rateLimiter({ windowMs: 15 * 60000, max: 20 });
const mailLimit = H.rateLimiter({ windowMs: 15 * 60000, max: 20 });
const readLimit = H.rateLimiter({ windowMs: 60000, max: 180 });
const dummyHash = auth.hashPassword(U.token(32));
const generic = 'Se i dati sono corretti riceverai un’email. Se hai già un account, accedi o recupera la password.';
async function me(req) {
  const s = await access.current(req);
  if (!s) return { authenticated: false, email_ready: access.mailReady() };
  const guest = s.booking_access_id ? await db.one('SELECT recipient_email FROM customer_booking_access WHERE tenant_id=$1 AND id=$2', [req.tenant.id, s.booking_access_id]) : null;
  return { authenticated: true, email_ready: access.mailReady(), mode: s.account_id ? 'account' : 'guest',
    profile: s.account_id ? { first_name: s.first_name, last_name: s.last_name, email: s.email, phone: s.phone } : { email: guest?.recipient_email } };
}
function version(b) { return U.int(b.version, { required: true, min: 1, name: 'Versione appuntamento' }); }
module.exports = function(r) {
  r.get('/api/customer/me', async req => { readLimit(req.ip); return me(req); });
  r.post('/api/customer/register', async req => {
    mailLimit(req.ip); access.requireMail();
    const b = await H.parseJson(req, 4000), recipient = access.email(b.email);
    if (!U.bool(b.consent_privacy)) throw H.bad('Accetta l’informativa privacy per creare il tuo account');
    const payload = { first_name: U.str(b.first_name, { required: true, max: 60, name: 'Nome' }),
      last_name: U.str(b.last_name, { required: true, max: 60, name: 'Cognome' }),
      phone: U.phone(b.phone), password_hash: auth.hashPassword(access.password(b.password)) };
    const exists = await db.one('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND email=$2', [req.tenant.id, recipient]);
    const reference = exists ? U.token(24) : await access.challenge(req.tenant, 'register', recipient, payload);
    return { ok: true, challenge_id: reference, message: generic };
  });
  r.post('/api/customer/verify-email', async (req, res) => {
    loginLimit(req.ip);
    const b = await H.parseJson(req, 2000);
    const raw = await access.consume(req, b.challenge_id, b.code, 'register', async (q, row) => {
      const p = row.payload;
      const account = await q.one(`INSERT INTO customer_accounts(tenant_id,email,first_name,last_name,phone,password_hash)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,email) DO NOTHING RETURNING id`,
        [req.tenant.id, row.email, p.first_name, p.last_name, p.phone, p.password_hash]);
      if (!account) return null;
      await q.query('INSERT INTO audit_log(tenant_id,action,entity,entity_id) VALUES($1,$2,$3,$4)',
        [req.tenant.id,'customer_registration_privacy_accepted','customer_account',String(account.id)]);
      return access.createSession(q, req, { account_id: account.id });
    });
    if (!raw) throw H.conflict('Accedi al tuo account o usa il recupero password');
    access.cookie(res, raw, true);
    return { ok: true };
  });
  r.post('/api/customer/login', async (req, res) => {
    loginLimit(req.ip);
    const b = await H.parseJson(req, 2000), recipient = access.email(b.email);
    if (typeof b.password !== 'string' || b.password.length > 128) throw new H.HttpError(401, 'Email o password non valide');
    const a = await db.one('SELECT * FROM customer_accounts WHERE tenant_id=$1 AND email=$2', [req.tenant.id, recipient]);
    const valid = auth.verifyPassword(b.password, a?.password_hash || dummyHash);
    if (!a || !valid || (a.locked_until && +new Date(a.locked_until) > Date.now())) {
      if (a) await db.query(`UPDATE customer_accounts SET failed_logins=failed_logins+1,
        locked_until=CASE WHEN failed_logins+1>=8 THEN now()+interval '15 minutes' ELSE locked_until END WHERE id=$1`, [a.id]);
      throw new H.HttpError(401, 'Email o password non valide. Se necessario attendi 15 minuti o recupera la password.');
    }
    const raw = await db.tx(async q => {
      await q.query('UPDATE customer_accounts SET failed_logins=0,locked_until=NULL WHERE id=$1', [a.id]);
      return access.createSession(q, req, { account_id: a.id });
    });
    access.cookie(res, raw, true); return { ok: true };
  });
  r.post('/api/customer/logout', async (req, res) => { await access.logout(req, res); return { ok: true }; });
  r.post('/api/customer/password/request', async req => {
    mailLimit(req.ip); access.requireMail();
    const b = await H.parseJson(req, 1000), recipient = access.email(b.email);
    const a = await db.one('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND email=$2', [req.tenant.id, recipient]);
    return { ok: true, message: generic, challenge_id: a ? await access.challenge(req.tenant, 'reset', recipient, { account_id: a.id }) : U.token(24) };
  });
  r.post('/api/customer/password/reset', async req => {
    loginLimit(req.ip);
    const b = await H.parseJson(req, 2000), hash = auth.hashPassword(access.password(b.password));
    await access.consume(req, b.challenge_id, b.code, 'reset', async (q, row) => {
      await q.query('UPDATE customer_accounts SET password_hash=$3,failed_logins=0,locked_until=NULL WHERE tenant_id=$1 AND id=$2 AND email=$4', [req.tenant.id, row.payload.account_id, hash, row.email]);
      await q.query('DELETE FROM customer_access_sessions WHERE tenant_id=$1 AND account_id=$2', [req.tenant.id, row.payload.account_id]);
      await q.query('INSERT INTO audit_log(tenant_id,action,entity,entity_id) VALUES($1,$2,$3,$4)',
        [req.tenant.id,'customer_password_reset','customer_account',String(row.payload.account_id)]);
    });
    return { ok: true, message: 'Password aggiornata. Accedi con la nuova password.' };
  });
  r.post('/api/customer/guest/request', async req => {
    mailLimit(req.ip); access.requireMail();
    const b = await H.parseJson(req, 1000), recipient = access.email(b.email);
    const ref = U.str(b.reference, { required: true, max: 32 }).trim();
    const a = await db.one('SELECT * FROM customer_booking_access WHERE tenant_id=$1 AND reference=$2 AND recipient_email=$3', [req.tenant.id, ref, recipient]);
    return { ok: true, message: 'Se email e riferimento corrispondono, riceverai un nuovo codice.',
      challenge_id: a ? await access.bookingCode(req.tenant, a) : U.token(24) };
  });
  r.post('/api/customer/guest/verify', async (req, res) => {
    loginLimit(req.ip);
    const b = await H.parseJson(req, 1000), existing = await access.current(req);
    const result = await access.consume(req, b.challenge_id, b.code, 'booking', async (q, row) => {
      const a = await q.one('SELECT * FROM customer_booking_access WHERE tenant_id=$1 AND id=$2 AND recipient_email=$3 FOR UPDATE', [req.tenant.id, row.payload.access_id, row.email]);
      if (!a) return null;
      if (existing?.account_id && existing.email === row.email) {
        await q.query('UPDATE customer_booking_access SET account_id=$3 WHERE tenant_id=$1 AND id=$2', [req.tenant.id, a.id, existing.account_id]);
        return { linked: true };
      }
      return { raw: await access.createSession(q, req, { booking_access_id: a.id }) };
    });
    if (!result) throw H.notFound('Prenotazione non disponibile');
    if (result.raw) access.cookie(res, result.raw);
    return { ok: true };
  });
  r.get('/api/customer/appointments', async req => {
    readLimit(req.ip);
    const s = access.requireSession(await access.current(req));
    const rows = await db.many(`SELECT a.*,x.reference AS client_reference FROM customer_booking_access x
      JOIN appointments a ON a.id=x.appointment_id AND a.tenant_id=x.tenant_id
      WHERE x.tenant_id=$1 AND (($2::bigint IS NOT NULL AND x.account_id=$2) OR x.id=$3) ORDER BY a.starts_at DESC LIMIT 500`,
      [req.tenant.id, s.account_id, s.booking_access_id]);
    return { appointments: await Promise.all(rows.map(async a => ({ id: a.id, reference: a.client_reference, version: a.version, ...await publicApi.bookingView(req.tenant, a) }))) };
  });
  r.get('/api/customer/appointments/:id/availability', async req => {
    readLimit(req.ip);
    const a = await access.owned(req, req.params.id);
    if (!(await publicApi.bookingView(req.tenant, a)).can_reschedule) throw H.bad('Per spostare questo appuntamento contatta il salone');
    return publicApi.bookingAvailability(req.tenant, a, req.query.date);
  });
  r.post('/api/customer/appointments/:id/move', async req => {
    readLimit(req.ip);
    const a = await access.owned(req, req.params.id), b = await H.parseJson(req, 1000);
    if (!(await publicApi.bookingView(req.tenant, a)).can_reschedule) throw H.bad('Per spostare questo appuntamento contatta il salone');
    const upd = await booking.rescheduleAppointment(req.tenant, a.id, { date: b.date, time: b.time, version: version(b), publicMode: true });
    hooks.onRescheduled(req.tenant, upd);
    return { ok: true };
  });
  r.post('/api/customer/appointments/:id/cancel', async req => {
    readLimit(req.ip);
    const a = await access.owned(req, req.params.id), b = await H.parseJson(req, 1000);
    if (!(await publicApi.bookingView(req.tenant, a)).editable) throw H.bad('Appuntamento non più annullabile online');
    const upd = await booking.setStatus(req.tenant, a.id, 'cancellato', { version: version(b), reason: 'Annullata dall’area clienti' });
    hooks.onStatus(req.tenant, upd, a.status); return { ok: true };
  });
  r.post('/api/admin/appointments/:id/customer-code', async req => {
    auth.require(req.user, 'agenda.edit'); access.requireMail();
    mailLimit(req.ip);
    const id = U.int(req.params.id, { min: 1 }), b = await H.parseJson(req, 1000);
    const recipient = access.email(b.email);
    const a = await db.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2', [req.tenant.id, id]);
    if (!a) throw H.notFound('Appuntamento non trovato');
    const x = await db.tx(async q => {
      await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`client-grant:${req.tenant.id}:${id}`]);
      let value = await q.one('SELECT * FROM customer_booking_access WHERE tenant_id=$1 AND appointment_id=$2 FOR UPDATE', [req.tenant.id, id]);
      if (value && value.recipient_email !== recipient) {
        if (!U.bool(b.confirm_recipient)) throw H.conflict('Destinatario diverso: conferma esplicitamente la revoca degli accessi precedenti.');
        await q.query('DELETE FROM customer_access_sessions WHERE tenant_id=$1 AND booking_access_id=$2', [req.tenant.id, value.id]);
        await q.query(`UPDATE customer_email_challenges SET consumed_at=now() WHERE tenant_id=$1 AND purpose='booking' AND payload->>'access_id'=$2`, [req.tenant.id, String(value.id)]);
        await q.query('UPDATE appointments SET manage_token=$3 WHERE tenant_id=$1 AND id=$2', [req.tenant.id, id, U.token(18)]);
        value = await q.one('UPDATE customer_booking_access SET recipient_email=$3,account_id=NULL WHERE tenant_id=$1 AND id=$2 RETURNING *', [req.tenant.id, value.id, recipient]);
      }
      return value || access.attachBooking(q, req.tenant, a, recipient);
    });
    await access.bookingCode(req.tenant, x);
    await db.query('INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id) VALUES($1,$2,$3,$4,$5)', [req.tenant.id,req.user.id,'customer_booking_code_sent','appointment',String(id)]);
    return { ok: true, reference: x.reference, message: 'Codice accettato dal servizio Gmail per l’invio al cliente.' };
  });
};
