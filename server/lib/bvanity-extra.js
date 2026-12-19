'use strict';
/*
 * Importa dal vecchio gestionale B-Vanity magazzino (un magazzino per sede), fornitori, uscite e card digitali (gift e VIP).
 * File: { format:'bvanity-extra', products:[…], expenses:[…], cards:[…] } preparato dall'export.
 * Ogni riga porta il riferimento B-Vanity (external_ref): ricaricare il file non crea doppioni.
 */
const crypto = require('crypto');
const U = require('./util');
const H = require('./http');

const MAX_BYTES = 20 * 1024 * 1024;
const locationKey = name => (/meta/i.test(name || '') ? 'meta' : 'sa');
const cents = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0 : Math.max(0, Math.round(Number(v) * 100)));
const txt = (v, max = 200) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const day = v => (Date.parse(v) ? new Date(v).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }) : null);

function parse(buffer) {
  if (!buffer.length) throw H.bad('Il file è vuoto.');
  if (buffer.length > MAX_BYTES) throw H.bad('Il file supera il limite di 20 MB.');
  let data;
  try { data = JSON.parse(buffer.toString('utf8')); } catch { throw H.bad('Il file non è l’export magazzino/uscite/card di B-Vanity.'); }
  if (data?.format !== 'bvanity-extra' || !Array.isArray(data.products) || !Array.isArray(data.expenses) || !Array.isArray(data.cards)) {
    throw H.bad('Il file non è l’export magazzino/uscite/card di B-Vanity.');
  }
  return { data, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
}

function method(payment = {}) {
  const used = [['contanti', payment.cash], ['carta', payment.card], ['bonifico', payment.bank], ['bonifico', payment.rid]].filter(([, v]) => Number(v) > 0);
  const kinds = [...new Set(used.map(([k]) => k))];
  return kinds.length === 1 ? kinds[0] : kinds.length ? 'misto' : null;
}

async function commit(c, tenantId, { data }) {
  const locs = await c.many('SELECT id, name FROM locations WHERE tenant_id=$1', [tenantId]);
  const locId = {}; for (const l of locs) locId[locationKey(l.name)] = l.id;

  // Fornitori: un solo elenco per tutto il salone, uniti per nome.
  const supplierId = new Map((await c.many('SELECT id, name FROM suppliers WHERE tenant_id=$1', [tenantId])).map(s => [s.name.toLowerCase(), s.id]));
  const supplier = async name => {
    const n = txt(name, 120); if (!n) return null;
    if (!supplierId.has(n.toLowerCase())) supplierId.set(n.toLowerCase(), (await c.one('INSERT INTO suppliers(tenant_id, name) VALUES ($1,$2) RETURNING id', [tenantId, n])).id);
    return supplierId.get(n.toLowerCase());
  };
  for (const p of data.products) await supplier(p.supplier);
  for (const e of data.expenses) await supplier(e.provider);

  const products = data.products.filter(p => txt(p.name)).map(p => ({
    ref: `bvanity:${p.ref}`, location_id: locId[p.shop] || null, name: txt(p.name, 200), sku: txt(p.code, 120), category: txt(p.category, 80),
    brand: txt(p.brand, 80), supplier_id: p.supplier ? supplierId.get(txt(p.supplier, 120).toLowerCase()) : null,
    cost_cents: cents(p.price_buy), price_cents: cents(p.price_sell), stock: Number(p.qty) || 0, min_stock: Math.max(0, Number(p.min) || 0),
    retail: Number(p.price_sell) > 0, created_at: Date.parse(p.created) ? p.created : null,
  }));
  let productsCreated = 0;
  for (let i = 0; i < products.length; i += 1000) {
    const r = await c.many(`INSERT INTO products(tenant_id, location_id, external_ref, name, sku, category, brand, supplier_id, cost_cents, price_cents, stock, min_stock, retail, created_at)
        SELECT $1, x.location_id, x.ref, x.name, x.sku, x.category, x.brand, x.supplier_id, x.cost_cents, x.price_cents, x.stock, x.min_stock, x.retail, COALESCE(x.created_at, now())
          FROM jsonb_to_recordset($2::jsonb) AS x(ref TEXT, location_id INT, name TEXT, sku TEXT, category TEXT, brand TEXT, supplier_id INT, cost_cents INT, price_cents INT,
               stock NUMERIC, min_stock NUMERIC, retail BOOLEAN, created_at TIMESTAMPTZ)
        ON CONFLICT (tenant_id, external_ref) WHERE external_ref IS NOT NULL DO NOTHING RETURNING id, stock`, [tenantId, JSON.stringify(products.slice(i, i + 1000))]);
    productsCreated += r.length;
    // La giacenza iniziale resta tracciata nei movimenti di magazzino.
    const moves = r.filter(x => Number(x.stock) !== 0);
    if (moves.length) await c.query(`INSERT INTO stock_movements(tenant_id, product_id, qty, kind, note)
        SELECT $1, x.id, x.stock, 'rettifica', 'Giacenza ripresa da B-Vanity' FROM jsonb_to_recordset($2::jsonb) AS x(id INT, stock NUMERIC)`, [tenantId, JSON.stringify(moves)]);
  }

  const expenses = data.expenses.filter(e => cents(e.amount) > 0 && day(e.date)).map(e => ({
    ref: `bvanity:${e.ref}`, location_id: locId[e.shop] || null, spent_on: day(e.date),
    category: txt([e.category, e.sub_category].filter(Boolean).join(' · ').toLowerCase(), 80) || 'altro',
    description: txt([e.name, e.notes].filter(Boolean).join(' – '), 300) || 'Spesa', amount_cents: cents(e.amount), method: method(e.payment),
    supplier_id: e.provider ? supplierId.get(txt(e.provider, 120).toLowerCase()) : null,
  }));
  const ex = expenses.length ? await c.many(`INSERT INTO expenses(tenant_id, location_id, external_ref, spent_on, category, description, amount_cents, method, supplier_id)
      SELECT $1, x.location_id, x.ref, x.spent_on, x.category, x.description, x.amount_cents, x.method, x.supplier_id
        FROM jsonb_to_recordset($2::jsonb) AS x(ref TEXT, location_id INT, spent_on DATE, category TEXT, description TEXT, amount_cents INT, method TEXT, supplier_id INT)
      ON CONFLICT (tenant_id, external_ref) WHERE external_ref IS NOT NULL DO NOTHING RETURNING id`, [tenantId, JSON.stringify(expenses)]) : [];

  // Card digitali: il saldo è il valore meno quanto già usato; il destinatario viene collegato al cliente con lo stesso telefono.
  let cardsCreated = 0;
  for (const cd of data.cards) {
    const initial = cents(cd.value); if (!initial || !txt(cd.code)) continue;
    const balance = Math.max(0, initial - cents(cd.usage));
    const expires = day(cd.expire);
    const status = balance === 0 ? 'esaurita' : !cd.active ? 'annullata' : expires && expires < day(new Date()) ? 'scaduta' : 'attiva';
    const person = p => (p ? txt(`${p.name || ''} ${p.surname || ''}`, 120) : null);
    const phone = U.normPhone(String(cd.recipient?.tel || '').replace(/[^\d+]/g, '')) || null;
    const customer = phone ? await c.one('SELECT id FROM customers WHERE tenant_id=$1 AND phone_norm=$2 AND NOT anonymized ORDER BY id LIMIT 1', [tenantId, phone]) : null;
    const message = [cd.type === 'vip' ? 'VIP card' : null, txt(cd.custom_description, 300), txt(cd.message, 500),
      person(cd.sender) ? `Regalata da ${person(cd.sender)}` : null].filter(Boolean).join(' · ') || null;
    const r = await c.one(`INSERT INTO gift_cards(tenant_id, external_ref, code, initial_cents, balance_cents, customer_id, recipient_name, message, expires_on, status, created_at)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11::timestamptz, now())
         WHERE NOT EXISTS(SELECT 1 FROM gift_cards WHERE tenant_id=$1 AND (external_ref=$2 OR upper(code)=upper($3))) RETURNING id`,
      [tenantId, `bvanity:${cd.ref}`, txt(cd.code, 40), initial, balance, customer?.id || null, person(cd.recipient), message, expires, status, Date.parse(cd.created) ? cd.created : null]);
    if (r) cardsCreated++;
  }
  return { products: productsCreated, expenses: ex.length, cards: cardsCreated, suppliers: supplierId.size };
}

module.exports = { parse, commit, MAX_BYTES };
