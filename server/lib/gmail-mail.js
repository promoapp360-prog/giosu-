'use strict';
const nodemailer = require('nodemailer');
const U = require('./util');
function validAddress(v) {
  return typeof v === 'string' && v.length <= 200 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(v);
}
function config() {
  const user = process.env.GMAIL_USER || '', password = process.env.GMAIL_APP_PASSWORD;
  let origin = null;
  try { const url = new URL(process.env.PUBLIC_BASE_URL); if (url.protocol === 'https:' && !url.username && !url.password) origin = url.origin; } catch (_) {}
  return { ready: process.env.GMAIL_ENABLED === 'true' && validAddress(user) && !!password && !!origin, user, password, origin };
}
function ready() { return config().ready; }
async function send(tenant, to, subject, text, attachments = []) {
  const c = config();
  if (!c.ready) return { status: 'non_configurato' };
  if (!validAddress(to)) return { status: 'errore' };
  const name = String(tenant?.settings?.brand?.name || tenant?.name || 'Il salone').replace(/[\r\n<>"]/g, '').slice(0, 80);
  const transport = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: c.user, pass: c.password }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    logger: false, debug: false, tls: { rejectUnauthorized: true } });
  try {
    const result = await transport.sendMail({ from: { name, address: c.user }, to: { address: to }, subject, text,
      html: `<div style="font-family:Arial,sans-serif;line-height:1.6">${U.escapeHtml(text).replace(/\n/g, '<br>')}</div>`,
      attachments: attachments.map(a => ({ filename: a.filename, content: Buffer.from(a.content, 'base64') })),
      disableFileAccess: true, disableUrlAccess: true });
    return result.accepted?.length ? { status: 'inviato' } : { status: 'errore' };
  } catch (_) {
    // Non esporre risposte SMTP, credenziali, destinatari o contenuto dei codici.
    return { status: 'errore' };
  } finally { transport.close(); }
}
module.exports = { config, ready, send, validAddress };
