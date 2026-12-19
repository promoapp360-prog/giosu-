'use strict';
/*
 * Importazione dei clienti esportati da B-Vanity (Clienti → Scarica CSV), un file per sede.
 * Le due sedi condividono quasi tutta la rubrica: lo stesso cliente non viene duplicato ma riceve l'etichetta della sede.
 * Etichetta: le sedi in cui ha almeno un ingresso; se non è mai venuto, tutte le sedi nei cui file compare.
 */
const crypto = require('crypto');
const U = require('./util');
const H = require('./http');

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 50000;
const REQUIRED = ['Anagrafica', 'Ingressi', 'Primo ingresso', 'Ultimo ingresso', 'Totale spesa'];

function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
      continue;
    }
    if (ch === '"' && field === '') { quoted = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\r' || ch === '\n') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += ch;
  }
  if (quoted) throw H.bad('Il CSV contiene virgolette non chiuse.');
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// gg/mm/aaaa → aaaa-mm-gg
function itDate(v) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v || '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(+d) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}
function euroCents(v) {
  const s = String(v || '').replace(/[€\s.]/g, '').replace(',', '.');
  const n = Number(s); return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
const clean = s => String(s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();

// "Nome Cognome - email - +39… - gg/mm/aaaa": il primo pezzo è il nome, gli altri si riconoscono dal formato.
function splitAnagrafica(raw) {
  const parts = clean(raw).split(' - ').map(clean);
  const out = { name: parts.shift() || '', phone: null, email: null, birth: null, extra: [] };
  for (const p of parts) {
    if (!p) continue;
    if (/@/.test(p) && !out.email) out.email = p.toLowerCase();
    else if (itDate(p) && !out.birth) out.birth = itDate(p);
    else if (/^\+?[\d\s().-]{6,}$/.test(p) && p.replace(/\D/g, '').length >= 6 && !out.phone) out.phone = p.replace(/[^\d+]/g, '');
    else out.extra.push(p);
  }
  return out;
}

function parseBvanityCsv(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || '');
  if (!buffer.length) throw H.bad('Il file CSV è vuoto.');
  if (buffer.length > MAX_BYTES) throw H.bad('Il CSV supera il limite di 8 MB.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, ''); } catch { throw H.bad('Il CSV deve essere codificato in UTF-8.'); }
  const parsed = parseCsv(text);
  const headers = (parsed.shift() || []).map(x => x.trim());
  for (const r of REQUIRED) if (!headers.includes(r)) throw H.bad(`Questo non sembra l'export clienti di B-Vanity: manca la colonna "${r}".`);
  const idx = Object.fromEntries(headers.map((x, i) => [x, i]));
  const records = [];
  for (const cells of parsed) {
    if (!cells.some(v => v.trim())) continue;
    if (cells.length !== headers.length) throw H.bad(`La riga ${records.length + 2} ha un numero di colonne diverso dall’intestazione.`);
    const get = k => clean(cells[idx[k]]);
    const a = splitAnagrafica(get('Anagrafica'));
    if (!a.name) continue;
    records.push({
      row_number: records.length + 1,
      data: Object.fromEntries(headers.map((x, i) => [x, cells[i]])),
      // In B-Vanity il nome è un campo unico, scritto a volte "Nome Cognome" e a volte "Cognome Nome": si tiene così com'è.
      first_name: a.name.slice(0, 120),
      last_name: null,
      full_name: a.name,
      phone: a.phone, phone_norm: U.normPhone(a.phone) || null, email: a.email, birth_date: a.birth,
      notes: a.extra.length ? a.extra.join(' · ') : null,
      visits: parseInt(get('Ingressi'), 10) || 0,
      first_visit: itDate(get('Primo ingresso')), last_visit: itDate(get('Ultimo ingresso')),
      spent_cents: euroCents(get('Totale spesa')),
    });
    if (records.length > MAX_ROWS) throw H.bad(`Il CSV supera il limite di ${MAX_ROWS} clienti.`);
  }
  if (!records.length) throw H.bad('Nel CSV non ci sono clienti da importare.');
  const stats = {
    record_count: records.length,
    with_phone: records.filter(r => r.phone_norm).length,
    with_email: records.filter(r => r.email).length,
    with_birth_date: records.filter(r => r.birth_date).length,
    with_visits: records.filter(r => r.visits > 0).length,
  };
  return { headers, records, stats, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
}

const nameKey = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Abbina ogni riga a un cliente già presente (stesso telefono, poi stessa email, poi stesso nome se la riga non ha contatti).
async function plan(c, tenantId, parsed) {
  const existing = await c.many(`SELECT id, phone_norm, lower(email) AS email, lower(trim(concat_ws(' ', first_name, last_name))) AS name
                                   FROM customers WHERE tenant_id=$1 AND NOT anonymized ORDER BY id`, [tenantId]);
  const byPhone = new Map(), byEmail = new Map(), byName = new Map();
  const remember = (id, r) => {
    if (r.phone_norm && !byPhone.has(r.phone_norm)) byPhone.set(r.phone_norm, id);
    if (r.email && !byEmail.has(r.email)) byEmail.set(r.email, id);
    const n = nameKey(r.name ?? r.full_name); if (n && !byName.has(n)) byName.set(n, id);
  };
  for (const e of existing) remember(e.id, e);
  let fresh = 0;
  const rows = parsed.records.map(r => {
    let id = (r.phone_norm && byPhone.get(r.phone_norm)) || (r.email && byEmail.get(r.email))
      || (!r.phone_norm && !r.email ? byName.get(nameKey(r.full_name)) : null) || null;
    let isNew = false;
    if (!id) { id = `new${fresh++}`; isNew = true; }
    remember(id, r);
    return { ...r, target: id, is_new: isNew };
  });
  return { rows, newCount: fresh, matched: rows.filter(r => !r.is_new).length };
}

async function commit(c, tenantId, location, batchId, parsed) {
  const locationId = location.id;
  const { rows, newCount } = await plan(c, tenantId, parsed);
  const ids = newCount ? (await c.many(`SELECT nextval(pg_get_serial_sequence('customers','id'))::int AS id FROM generate_series(1,$1)`, [newCount])).map(x => x.id) : [];
  const resolve = t => (typeof t === 'string' ? ids[+t.slice(3)] : t);
  const created = new Set();
  const inserts = [], updates = [];
  for (const r of rows) {
    const id = resolve(r.target);
    const base = { id, first_name: r.first_name, last_name: r.last_name, phone: r.phone, phone_norm: r.phone_norm, email: r.email,
      birth_date: r.birth_date, notes: r.notes, first_visit: r.first_visit, last_visit: r.last_visit };
    if (r.is_new && !created.has(id)) { created.add(id); inserts.push(base); } else updates.push(base);
  }
  const cols = `id INT, first_name TEXT, last_name TEXT, phone TEXT, phone_norm TEXT, email TEXT, birth_date DATE, notes TEXT, first_visit DATE, last_visit DATE`;
  if (inserts.length) await c.query(`INSERT INTO customers(id, tenant_id, first_name, last_name, phone, phone_norm, email, birth_date, notes, last_visit_at, created_at)
      SELECT x.id, $1, x.first_name, x.last_name, x.phone, x.phone_norm, x.email, x.birth_date, x.notes,
             x.last_visit::timestamp AT TIME ZONE 'Europe/Rome', COALESCE(x.first_visit::timestamp AT TIME ZONE 'Europe/Rome', now())
        FROM jsonb_to_recordset($2::jsonb) AS x(${cols})`, [tenantId, JSON.stringify(inserts)]);
  // Clienti già presenti: si completano solo i campi vuoti, nulla di quanto già salvato viene sovrascritto.
  for (let i = 0; i < updates.length; i += 2000) {
    await c.query(`UPDATE customers c SET
        phone = COALESCE(c.phone, x.phone), phone_norm = COALESCE(c.phone_norm, x.phone_norm), email = COALESCE(c.email, x.email),
        birth_date = COALESCE(c.birth_date, x.birth_date),
        last_visit_at = GREATEST(c.last_visit_at, x.last_visit::timestamp AT TIME ZONE 'Europe/Rome'),
        created_at = LEAST(c.created_at, COALESCE(x.first_visit::timestamp AT TIME ZONE 'Europe/Rome', c.created_at))
      FROM jsonb_to_recordset($2::jsonb) AS x(${cols}) WHERE c.tenant_id=$1 AND c.id=x.id`, [tenantId, JSON.stringify(updates.slice(i, i + 2000))]);
  }
  const recs = rows.map(r => ({ customer_id: resolve(r.target), row_number: r.row_number,
    source_data: { ...r.data, _sede: String(location.name || '').split(/\s+[–-]\s+/).pop(), _location_id: locationId, _ingressi: r.visits, _spesa_cents: r.spent_cents } }));
  await c.query(`INSERT INTO customer_import_records(tenant_id, batch_id, customer_id, row_number, acquisition_date, source_data)
      SELECT $1, $2, x.customer_id, x.row_number, NULL, x.source_data FROM jsonb_to_recordset($3::jsonb) AS x(customer_id INT, row_number INT, source_data JSONB)`,
    [tenantId, batchId, JSON.stringify(recs)]);
  await relabel(c, tenantId);
  return { imported_count: rows.length, created_count: inserts.length, merged_count: rows.length - inserts.length };
}

// Ricalcola l'etichetta di sede di tutti i clienti arrivati da B-Vanity.
async function relabel(c, tenantId) {
  await c.query(`UPDATE customers c SET location_ids = s.locs FROM (
      SELECT r.customer_id,
             COALESCE(array_agg(DISTINCT (r.source_data->>'_location_id')::int) FILTER (WHERE (r.source_data->>'_ingressi')::int > 0),
                      array_agg(DISTINCT (r.source_data->>'_location_id')::int)) AS locs
        FROM customer_import_records r JOIN customer_import_batches b ON b.id=r.batch_id AND b.source='bvanity'
       WHERE r.tenant_id=$1 AND r.source_data ? '_location_id' GROUP BY r.customer_id) s
     WHERE c.tenant_id=$1 AND c.id=s.customer_id`, [tenantId]);
}

module.exports = { parseBvanityCsv, plan, commit, MAX_BYTES };
