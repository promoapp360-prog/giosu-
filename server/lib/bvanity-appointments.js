'use strict';
/*
 * Importa appuntamenti e schede clienti esportati dal vecchio gestionale B-Vanity (file JSON preparato dall'export).
 * Formato: { format:'bvanity-appointments', customers:[{key,name,surname,tel,mail,gender,birth,notes:[{text,time}]}],
 *            appointments:[{shop:'sa'|'meta', group, start, end, status, note, service, operator, customer}] }
 * Ogni riga B-Vanity è un servizio; le righe con lo stesso `group` sono una sola visita.
 * Una visita già importata (order_code 'bvanity:<group>') non viene ricreata: il file si può ricaricare senza doppioni.
 */
const crypto = require('crypto');
const U = require('./util');
const H = require('./http');

const MAX_BYTES = 40 * 1024 * 1024;
const LOC_LABEL = { sa: "Sant'Agnello", meta: 'Meta' };
const locationKey = name => (/meta/i.test(name || '') ? 'meta' : 'sa');
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
// Nomi scritti male in B-Vanity → nome del servizio nel listino.
const ALIAS = { 'tonalizzante vegeatale': 'tonalizzante vegetale', 'trattamento instanei': 'trattamento istantaneo', 'exention': 'extension', 'montaggio exention': 'montaggio extension' };
const svcKey = s => ALIAS[norm(s)] || norm(s);

function parse(buffer) {
  if (!buffer.length) throw H.bad('Il file è vuoto.');
  if (buffer.length > MAX_BYTES) throw H.bad('Il file supera il limite di 40 MB.');
  let data;
  try { data = JSON.parse(buffer.toString('utf8')); } catch { throw H.bad('Il file non è un export appuntamenti B-Vanity valido.'); }
  if (data?.format !== 'bvanity-appointments' || !Array.isArray(data.appointments) || !Array.isArray(data.customers)) {
    throw H.bad('Il file non è un export appuntamenti B-Vanity valido.');
  }
  for (const a of data.appointments) {
    if (!['sa', 'meta'].includes(a.shop) || !a.group || !a.start || !a.end || Number.isNaN(Date.parse(a.start)) || !(Date.parse(a.end) > Date.parse(a.start))) {
      throw H.bad('Nel file c’è un appuntamento con dati non validi.');
    }
  }
  return { data, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
}

async function lookups(c, tenantId) {
  const locs = await c.many('SELECT id, name FROM locations WHERE tenant_id=$1', [tenantId]);
  const locId = {}; for (const l of locs) locId[locationKey(l.name)] = l.id;
  const staff = await c.many('SELECT id, name, location_id, active FROM staff WHERE tenant_id=$1 ORDER BY active DESC, id', [tenantId]);
  const staffByName = new Map(); for (const s of staff) if (!staffByName.has(norm(s.name))) staffByName.set(norm(s.name), s);
  const services = await c.many(`SELECT s.id, s.name, s.price_cents, s.processing_start_min, s.processing_min, s.active, sc.name AS category
                                   FROM services s LEFT JOIN service_categories sc ON sc.id=s.category_id WHERE s.tenant_id=$1 ORDER BY s.active DESC, s.id`, [tenantId]);
  const svc = { sa: new Map(), meta: new Map(), any: new Map() };
  for (const s of services) {
    const key = norm(s.name);
    for (const k of ['sa', 'meta']) if (String(s.category || '').startsWith(`${LOC_LABEL[k]} · `) && !svc[k].has(key)) svc[k].set(key, s);
    if (!svc.any.has(key)) svc.any.set(key, s);
  }
  return { locId, staffByName, svc };
}

// Clienti: stesso telefono, poi stessa email, poi stesso nome (in B-Vanity "Nome Cognome" o "Cognome Nome").
async function matchCustomers(c, tenantId, customers, locId, firstShop) {
  const rows = await c.many(`SELECT id, phone_norm, lower(email) AS email, lower(trim(concat_ws(' ', first_name, last_name))) AS name, audience, birth_date
                               FROM customers WHERE tenant_id=$1 AND NOT anonymized ORDER BY id`, [tenantId]);
  const byPhone = new Map(), byEmail = new Map(), byName = new Map();
  const remember = r => {
    if (r.phone_norm && !byPhone.has(r.phone_norm)) byPhone.set(r.phone_norm, r.id);
    if (r.email && !byEmail.has(r.email)) byEmail.set(r.email, r.id);
    if (r.name && !byName.has(norm(r.name))) byName.set(norm(r.name), r.id);
  };
  rows.forEach(remember);
  const idOf = new Map(), notes = []; let created = 0;
  for (const cu of customers) {
    const phone = U.normPhone(String(cu.tel || '').replace(/[^\d+]/g, '')) || null;
    const email = String(cu.mail || '').trim().toLowerCase() || null;
    const n1 = norm(`${cu.name || ''} ${cu.surname || ''}`), n2 = norm(`${cu.surname || ''} ${cu.name || ''}`);
    let id = (phone && byPhone.get(phone)) || (email && byEmail.get(email)) || byName.get(n1) || byName.get(n2) || null;
    const audience = cu.gender === 'female' ? 'donna' : cu.gender === 'male' ? 'uomo' : null;
    const birth = /^\d{4}-\d{2}-\d{2}/.test(cu.birth || '') ? String(cu.birth).slice(0, 10) : null;
    if (!id) {
      const full = `${cu.name || ''} ${cu.surname || ''}`.replace(/\s+/g, ' ').trim() || 'Cliente B-Vanity';
      const locs = [...new Set((firstShop.get(cu.key) || []).map(k => locId[k]).filter(Boolean))];
      id = (await c.one(`INSERT INTO customers(tenant_id, first_name, phone, phone_norm, email, audience, birth_date, location_ids)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [tenantId, full.slice(0, 120), phone, phone, email, audience, birth, locs])).id;
      created++;
      remember({ id, phone_norm: phone, email, name: full });
    } else {
      await c.query(`UPDATE customers SET audience=COALESCE(audience,$3), birth_date=COALESCE(birth_date,$4::date),
                       phone=COALESCE(phone,$5), phone_norm=COALESCE(phone_norm,$5), email=COALESCE(email,$6) WHERE tenant_id=$1 AND id=$2`,
        [tenantId, id, audience, birth, phone, email]);
    }
    idOf.set(cu.key, id);
    for (const n of cu.notes || []) {
      const text = String(n.text || '').trim();
      if (text) notes.push({ customer_id: id, body: text.slice(0, 4000), created_at: Date.parse(n.time) ? n.time : null });
    }
  }
  // Note tecniche (formule colore ecc.): ognuna diventa una nota nella scheda, senza ripetere quelle già presenti.
  for (let i = 0; i < notes.length; i += 2000) {
    await c.query(`INSERT INTO customer_notes(tenant_id, customer_id, kind, body, created_at)
                   SELECT DISTINCT ON (x.customer_id, x.body) $1, x.customer_id, 'formula', x.body, COALESCE(x.created_at, now())
                     FROM jsonb_to_recordset($2::jsonb) AS x(customer_id INT, body TEXT, created_at TIMESTAMPTZ)
                    WHERE NOT EXISTS(SELECT 1 FROM customer_notes n WHERE n.tenant_id=$1 AND n.customer_id=x.customer_id AND n.body=x.body)`,
      [tenantId, JSON.stringify(notes.slice(i, i + 2000))]);
  }
  return { idOf, created };
}

async function insertBlock(c, tenantId, apptId, staffId, s, e) {
  if (!(e > s)) return;
  await c.query('SAVEPOINT bv_block');
  try {
    await c.query('INSERT INTO busy_blocks(tenant_id, appointment_id, staff_id, during) VALUES ($1,$2,$3,tstzrange($4,$5))', [tenantId, apptId, staffId, s, e]);
    await c.query('RELEASE SAVEPOINT bv_block');
  } catch (err) {
    await c.query('ROLLBACK TO SAVEPOINT bv_block'); await c.query('RELEASE SAVEPOINT bv_block');
    if (err?.code !== '23P01') throw err;
  }
}

async function commit(c, tenantId, { data }) {
  const L = await lookups(c, tenantId);
  const firstShop = new Map();
  for (const a of data.appointments) { const l = firstShop.get(a.customer) || []; if (!l.includes(a.shop)) l.push(a.shop); firstShop.set(a.customer, l); }
  const { idOf, created: customersCreated } = await matchCustomers(c, tenantId, data.customers, L.locId, firstShop);

  const groups = new Map();
  for (const a of data.appointments) { const k = `${a.shop}:${a.group}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
  const done = new Set((await c.many(`SELECT order_code FROM appointments WHERE tenant_id=$1 AND order_code LIKE 'bvanity:%'`, [tenantId])).map(r => r.order_code));
  const now = Date.now();
  const report = { appointments: 0, skipped_existing: 0, services: 0, unknown_services: new Set(), unknown_operators: new Set(), customers_created: customersCreated };

  const appts = [], items = [], blocks = [], lastVisit = new Map();
  for (const [key, rows] of groups) {
    const code = `bvanity:${key}`;
    if (done.has(code)) { report.skipped_existing++; continue; }
    rows.sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
    const shop = rows[0].shop;
    const its = rows.map(r => {
      let st = L.staffByName.get(norm(r.operator));
      if (!st) { report.unknown_operators.add(r.operator || '(nessuno)'); st = [...L.staffByName.values()].find(s => s.active && (s.location_id === L.locId[shop] || s.location_id == null)); }
      const sv = L.svc[shop].get(svcKey(r.service)) || L.svc.any.get(svcKey(r.service)) || null;
      if (!sv) report.unknown_services.add(r.service || '(senza nome)');
      return { r, st, sv };
    });
    if (!its[0].st) continue;
    const start = Math.min(...rows.map(r => Date.parse(r.start))), end = Math.max(...rows.map(r => Date.parse(r.end)));
    const future = end > now, customerId = idOf.get(rows[0].customer) || null, idx = appts.length;
    appts.push({ idx, location_id: L.locId[shop] || null, customer_id: customerId, staff_id: its[0].st.id,
      starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(), status: future ? 'confermato' : 'completato',
      internal_notes: [...new Set(rows.map(r => String(r.note || '').trim()).filter(Boolean))].join('\n') || null,
      total_cents: its.reduce((t, i) => t + (i.sv?.price_cents || 0), 0), manage_token: U.token(18), order_code: code,
      reminder: future ? null : new Date(start).toISOString(), created_at: new Date(Math.min(start, now)).toISOString() });
    its.forEach(({ r, st, sv }, sort) => {
      const s = Date.parse(r.start), e = Date.parse(r.end);
      const pStart = sv?.processing_min ? sv.processing_start_min : 0, pMin = sv?.processing_min || 0;
      const fits = pMin > 0 && (pStart + pMin) * 60000 <= e - s;
      items.push({ idx, service_id: sv?.id || null, name: sv?.name || r.service || 'Servizio', price_cents: sv?.price_cents || 0,
        starts_at: r.start, ends_at: r.end, sort, staff_id: st.id, p_start: fits ? pStart : 0, p_min: fits ? pMin : 0 });
      // Solo gli appuntamenti futuri occupano l'agenda per le prenotazioni online (i tempi di posa restano liberi).
      if (future) {
        const spans = fits ? [[s, s + pStart * 60000], [s + (pStart + pMin) * 60000, e]] : [[s, e]];
        for (const [a, b] of spans) if (b > a) blocks.push({ idx, staff_id: st.id, s: new Date(a), e: new Date(b) });
      }
    });
    if (!future && customerId) lastVisit.set(customerId, Math.max(lastVisit.get(customerId) || 0, start));
  }
  if (appts.length) {
    const ids = (await c.many(`SELECT nextval(pg_get_serial_sequence('appointments','id'))::int AS id FROM generate_series(1,$1)`, [appts.length])).map(x => x.id);
    appts.forEach(a => { a.id = ids[a.idx]; }); items.forEach(i => { i.appointment_id = ids[i.idx]; }); blocks.forEach(b => { b.appointment_id = ids[b.idx]; });
    for (let i = 0; i < appts.length; i += 1000) {
      await c.query(`INSERT INTO appointments(id, tenant_id, location_id, customer_id, staff_id, starts_at, ends_at, status, source, internal_notes,
                       total_cents, manage_token, order_code, reminder_sent_at, reminder_2h_sent_at, created_at)
                     SELECT x.id, $1, x.location_id, x.customer_id, x.staff_id, x.starts_at, x.ends_at, x.status, 'staff', x.internal_notes,
                            x.total_cents, x.manage_token, x.order_code, x.reminder, x.reminder, x.created_at
                       FROM jsonb_to_recordset($2::jsonb) AS x(id INT, location_id INT, customer_id INT, staff_id INT, starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ,
                            status TEXT, internal_notes TEXT, total_cents INT, manage_token TEXT, order_code TEXT, reminder TIMESTAMPTZ, created_at TIMESTAMPTZ)`,
        [tenantId, JSON.stringify(appts.slice(i, i + 1000))]);
    }
    for (let i = 0; i < items.length; i += 2000) {
      await c.query(`INSERT INTO appointment_services(tenant_id, appointment_id, service_id, name, price_cents, starts_at, ends_at, sort, staff_id,
                       processing_start_snapshot, processing_snapshot, buffer_snapshot)
                     SELECT $1, x.appointment_id, x.service_id, x.name, x.price_cents, x.starts_at, x.ends_at, x.sort, x.staff_id, x.p_start, x.p_min, 0
                       FROM jsonb_to_recordset($2::jsonb) AS x(appointment_id INT, service_id INT, name TEXT, price_cents INT, starts_at TIMESTAMPTZ,
                            ends_at TIMESTAMPTZ, sort INT, staff_id INT, p_start INT, p_min INT)`,
        [tenantId, JSON.stringify(items.slice(i, i + 2000))]);
    }
    for (const b of blocks) await insertBlock(c, tenantId, b.appointment_id, b.staff_id, b.s, b.e);
    if (lastVisit.size) await c.query(`UPDATE customers c SET last_visit_at=GREATEST(c.last_visit_at, x.v) FROM jsonb_to_recordset($2::jsonb) AS x(id INT, v TIMESTAMPTZ)
                                        WHERE c.tenant_id=$1 AND c.id=x.id`, [tenantId, JSON.stringify([...lastVisit].map(([id, v]) => ({ id, v: new Date(v).toISOString() })))]);
  }
  report.appointments = appts.length; report.services = items.length;
  return { ...report, unknown_services: [...report.unknown_services].slice(0, 50), unknown_operators: [...report.unknown_operators] };
}

module.exports = { parse, commit, MAX_BYTES };
