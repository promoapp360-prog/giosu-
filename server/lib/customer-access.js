'use strict';
const crypto = require('crypto');
const db = require('./db'), H = require('./http'), U = require('./util'), auth = require('./auth'), mail = require('./gmail-mail');
const COOKIE = 'pa_customer';
function email(v) { const value=U.email(v, { required: true });if(!mail.validAddress(value))throw H.bad('Email non valida: inserisci un solo indirizzo');return value; }
function password(v) {
  if (typeof v !== 'string' || v.length < 10 || v.length > 128) throw H.bad('Usa una password da 10 a 128 caratteri');
  return v;
}
function mailReady() { return mail.ready() && !!process.env.SESSION_SECRET; }
function requireMail() {
  if (!mailReady()) {
    const e = new H.HttpError(503, 'Il servizio email del salone non è ancora attivo. Contatta il salone per prenotare o accedere.');
    e.expose = true; throw e;
  }
}
function hashCookie(req) {
  const raw = H.parseCookies(req.headers.cookie)[COOKIE];
  return raw && /^[\w-]{40,64}$/.test(raw) ? U.sha256(raw) : null;
}
async function current(req, q = db) {
  const hash = hashCookie(req);
  if (!hash) return null;
  return q.one(`SELECT s.*,a.email,a.first_name,a.last_name,a.phone
    FROM customer_access_sessions s LEFT JOIN customer_accounts a ON a.id=s.account_id AND a.tenant_id=s.tenant_id
    WHERE s.token_hash=$1 AND s.tenant_id=$2 AND s.expires_at>now()`, [hash, req.tenant.id]);
}
function requireSession(s) { if (!s) throw new H.HttpError(401, 'Accedi all’area clienti o inserisci il codice della prenotazione'); return s; }
async function createSession(q, req, { account_id = null, booking_access_id = null }) {
  const raw = U.token(32);
  await q.query(`INSERT INTO customer_access_sessions(token_hash,tenant_id,account_id,booking_access_id,expires_at)
    VALUES($1,$2,$3,$4,now()+($5||' hours')::interval)`, [U.sha256(raw), req.tenant.id, account_id, booking_access_id, account_id ? '168' : '4']);
  const old = hashCookie(req);
  if (old) await q.query('DELETE FROM customer_access_sessions WHERE tenant_id=$1 AND token_hash=$2', [req.tenant.id, old]);
  return raw;
}
function cookie(res, raw, account = false) {
  H.setCookie(res, COOKIE, raw || '', { maxAge: raw ? (account ? 604800 : 14400) : 0,
    secure: process.env.NODE_ENV === 'production' || !!process.env.REPLIT_DEPLOYMENT });
}
async function logout(req, res) {
  await db.query('DELETE FROM customer_access_sessions WHERE tenant_id=$1 AND token_hash=$2', [req.tenant.id, hashCookie(req)]);
  cookie(res, null);
}
function codeHash(reference, code) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update(reference + ':' + code).digest('hex');
}
async function challenge(t, purpose, recipient, payload = {}, { bookingSummary = null } = {}) {
  requireMail();
  const reference = U.token(24), code = String(crypto.randomInt(0, 100000000)).padStart(8, '0');
  await db.tx(async q => {
    await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`client-mail:${t.id}:${recipient}`]);
    const n = await q.one(`SELECT count(*)::int n FROM customer_email_challenges WHERE tenant_id=$1 AND email=$2 AND created_at>now()-interval '15 minutes'`, [t.id, recipient]);
    if (n.n >= 5) throw new H.HttpError(429, 'Hai richiesto troppi codici. Attendi 15 minuti.');
    await q.query(`UPDATE customer_email_challenges SET consumed_at=now() WHERE tenant_id=$1 AND email=$2 AND purpose=$3 AND consumed_at IS NULL`, [t.id, recipient, purpose]);
    await q.query(`INSERT INTO customer_email_challenges(reference,tenant_id,purpose,email,code_hash,payload) VALUES($1,$2,$3,$4,$5,$6)`,
      [reference, t.id, purpose, recipient, codeHash(reference, code), payload]);
  });
  const label = bookingSummary
    ? (bookingSummary.status === 'in_attesa' ? 'Richiesta ricevuta' : 'Prenotazione confermata')
    : { register: 'Conferma la registrazione', reset: 'Recupera la password', booking: 'Gestisci il tuo appuntamento' }[purpose];
  const params = new URLSearchParams({ verify: reference, purpose });
  if (purpose === 'booking') params.set('reference', payload.booking_reference);
  // Il collegamento apre il modulo anche su un altro dispositivo, ma non contiene il codice.
  const url = mail.config().origin + '/area-clienti#' + params.toString();
  const summaryText = bookingSummary
    ? (bookingSummary.status === 'in_attesa'
        ? `Abbiamo ricevuto la tua richiesta da ${t.settings.brand.name} per ${bookingSummary.data} alle ${bookingSummary.ora}.\nServizi: ${bookingSummary.servizi}${bookingSummary.operatore ? `\nOperatore: ${bookingSummary.operatore}` : ''}\nTi confermeremo al più presto.\n\n`
        : `La tua prenotazione da ${t.settings.brand.name} è confermata per ${bookingSummary.data} alle ${bookingSummary.ora}.\nServizi: ${bookingSummary.servizi}${bookingSummary.operatore ? `\nOperatore: ${bookingSummary.operatore}` : ''}\n\n`)
    : '';
  const codePrompt = purpose === 'booking' ? 'Il tuo codice riservato per gestire l’appuntamento è' : 'Il tuo codice riservato è';
  const result = await mail.send(t, recipient, `${label} · ${t.settings.brand.name}`,
    `${label}\n\n${summaryText}${codePrompt}: ${code}\n\n${purpose === 'booking' ? 'Riferimento prenotazione: ' + payload.booking_reference + '\n\n' : ''}` +
    `Apri ${url} e inserisci il codice nella procedura che hai iniziato.\nIl codice scade fra 15 minuti e si può usare una sola volta. Non condividerlo con nessuno.\n\nSe non hai richiesto questo messaggio, ignoralo.`);
  if (result.status !== 'inviato') {
    await db.query('UPDATE customer_email_challenges SET consumed_at=now() WHERE reference=$1', [reference]);
    const e = new H.HttpError(502, 'Non è stato possibile inviare l’email. Riprova più tardi o contatta il salone.'); e.expose = true; throw e;
  }
  return reference;
}
// Gli errori sul codice vengono restituiti fuori dalla transazione: i tentativi errati devono essere salvati.
async function consume(req, reference, code, purpose, apply) {
  if (!process.env.SESSION_SECRET) throw Object.assign(new H.HttpError(503, 'Il servizio di verifica email non è configurato'), { expose: true });
  if (typeof reference !== 'string' || !/^[\w-]{32}$/.test(reference) || !/^\d{8}$/.test(String(code || ''))) throw H.bad('Inserisci il codice di 8 cifre ricevuto via email');
  const result = await db.tx(async q => {
    const row = await q.one(`SELECT * FROM customer_email_challenges WHERE reference=$1 AND tenant_id=$2 AND purpose=$3 FOR UPDATE`, [reference, req.tenant.id, purpose]);
    if (!row || row.consumed_at || +new Date(row.expires_at) <= Date.now() || row.attempts >= 5) return { invalid: true };
    await q.query('UPDATE customer_email_challenges SET attempts=attempts+1 WHERE reference=$1', [reference]);
    const expected = Buffer.from(row.code_hash, 'hex'), got = Buffer.from(codeHash(reference, String(code)), 'hex');
    if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return { invalid: true };
    const value = await apply(q, row);
    await q.query('UPDATE customer_email_challenges SET consumed_at=now() WHERE reference=$1', [reference]);
    return { value };
  });
  if (result.invalid) throw new H.HttpError(401, 'Codice non valido, scaduto o già utilizzato. Richiedine uno nuovo.');
  return result.value;
}
async function owned(req, id, q = db) {
  const s = requireSession(await current(req, q));
  const a = await q.one(`SELECT a.*,x.id AS client_access_id,x.reference AS client_reference
    FROM customer_booking_access x JOIN appointments a ON a.id=x.appointment_id AND a.tenant_id=x.tenant_id
    WHERE x.tenant_id=$1 AND a.id=$2 AND (($3::bigint IS NOT NULL AND x.account_id=$3) OR x.id=$4)`,
    [req.tenant.id, U.int(id, { min: 1 }), s.account_id, s.booking_access_id]);
  if (!a) throw H.notFound('Appuntamento non trovato');
  return a;
}
async function attachBooking(q, t, a, recipient, accountId = null, request = {}) {
  return q.one(`INSERT INTO customer_booking_access(tenant_id,appointment_id,account_id,recipient_email,reference,request_key,request_hash)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [t.id, a.id, accountId, email(recipient), U.token(9), request.key || null, request.hash || null]);
}
async function bookingCode(t, access, { appointment = null } = {}) {
  let bookingSummary = null;
  if (appointment) {
    const v = await require('./notifications').appointmentVars(t, appointment);
    bookingSummary = { status: appointment.status, data: v.data, ora: v.ora, servizi: v.servizi, operatore: v.operatore };
  }
  return challenge(t, 'booking', access.recipient_email, { access_id: access.id, booking_reference: access.reference }, { bookingSummary });
}
module.exports = { email, password, mailReady, requireMail, current, requireSession, createSession, cookie, logout, challenge, consume, owned, attachBooking, bookingCode };
