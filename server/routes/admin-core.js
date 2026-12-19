'use strict';
const db = require('../lib/db');
const H = require('../lib/http');
const U = require('../lib/util');
const auth = require('../lib/auth');
const tenants = require('../lib/tenant');
const events = require('../lib/events');
const notifications = require('../lib/notifications');
const policy = require('../lib/appointment-policy');

// ---------------------------------------------------------------------------
// CRUD generico con whitelist di campi, validazione e isolamento per tenant
// Tipi: s=testo breve, t=testo lungo, i=intero, n=numero, c=importo € -> centesimi, b=booleano,
//       d=data, dt=data/ora locale, ia=lista interi, e=enum, color
// ---------------------------------------------------------------------------
const AUD = ['donna', 'uomo', 'bambino'];
const RES = {
  categories: { table: 'service_categories', perm: 'services.manage', read: 'agenda.view', order: 'audience, sort, id', search: ['name'],
    fields: { name: 's!', audience: ['e!', AUD], sort: 'i' } },
  services: { table: 'services', perm: 'services.manage', read: 'agenda.view', order: 'audience, sort, id', search: ['name', 'short_name', 'description'],
    fields: { category_id: 'i', audience: ['e!', AUD], gender: ['e', ['donna', 'uomo', 'unisex']], name: 's!', short_name: 's', color: 's', description: 't',
      price_cents: 'c', price_from: 'b', duration_min: 'i!', processing_start_min: 'i', processing_min: 'i', buffer_min: 'i',
      has_variants: 'b', package_only: 'b', quick_pick: 'b', staff_restricted: 'b', online_bookable: 'b', active: 'b', sort: 'i' } },
  suppliers: { table: 'suppliers', perm: 'inventory.manage', read: 'inventory.view', order: 'name', search: ['name', 'email', 'phone'],
    fields: { name: 's!', phone: 's', email: 's', notes: 't' } },
  products: { table: 'products', perm: 'inventory.manage', read: 'inventory.view', order: 'name', search: ['name', 'sku', 'brand', 'category'],
    fields: { name: 's!', sku: 's', category: 's', brand: 's', supplier_id: 'i', location_id: 'i', cost_cents: 'c', price_cents: 'c', min_stock: 'n', unit: 's', retail: 'b', active: 'b' },
    createOnly: { stock: 'n' } },
  promotions: { table: 'promotions', perm: 'marketing.manage', read: 'cash.use', order: 'active DESC, id DESC', search: ['title', 'code'],
    fields: { title: 's!', description: 't', kind: ['e!', ['percent', 'fixed']], value: 'n!', service_ids: 'ia', code: 's', starts_on: 'd', ends_on: 'd',
      birthday: 'b', max_uses: 'i', public: 'b', active: 'b' } },
  packages: { table: 'packages', perm: 'marketing.manage', read: 'cash.use', order: 'active DESC, name', search: ['name'],
    fields: { name: 's!', description: 't', service_id: 'i', sessions: 'i!', price_cents: 'c!', validity_days: 'i', public: 'b', active: 'b' } },
  giftcards: { table: 'gift_cards', perm: 'marketing.manage', read: 'cash.use', order: 'id DESC', search: ['code', 'recipient_name'],
    fields: { recipient_name: 's', message: 't', expires_on: 'd', customer_id: 'i', status: ['e', ['attiva', 'esaurita', 'scaduta', 'annullata']] },
    createOnly: { initial_cents: 'c!' } },
  expenses: { table: 'expenses', perm: 'cash.reports', read: 'cash.reports', order: 'spent_on DESC, id DESC', search: ['description', 'category'],
    fields: { spent_on: 'd!', category: 's!', description: 's!', amount_cents: 'c!', method: 's', supplier_id: 'i', location_id: 'i' } },
  reviews: { table: 'reviews', perm: 'site.manage', read: 'site.manage', order: 'created_at DESC', search: ['author', 'body'],
    fields: { author: 's!', rating: 'i!', body: 't!', source: 's', approved: 'b' } },
  gallery: { table: 'gallery', perm: 'site.manage', read: 'site.manage', order: 'sort, id', search: ['caption'],
    fields: { url: 's!', caption: 's', audience: 's', sort: 'i', active: 'b' } },
  absences: { table: 'absences', perm: 'staff.manage', read: 'agenda.view', order: 'starts_at DESC', search: ['reason'],
    fields: { staff_id: 'i', kind: ['e!', ['ferie', 'malattia', 'permesso', 'ritardo', 'chiusura', 'altro']], starts_at: 'dt!', ends_at: 'dt!', reason: 's' } },
  locations: { table: 'locations', perm: 'settings.manage', read: 'agenda.view', order: 'is_main DESC, id', search: ['name'],
    fields: { name: 's!', address: 's', phone: 's', is_main: 'b' } },
};

function coerce(type, v, name) {
  const [t, list] = Array.isArray(type) ? type : [type];
  const req = t.endsWith('!');
  const base = t.replace('!', '');
  const label = name;
  if (v === undefined) return undefined;
  switch (base) {
    case 's': return U.str(v, { max: 300, required: req, name: label });
    case 't': return U.str(v, { max: 10000, required: req, name: label });
    case 'i': return U.int(v, { required: req, name: label });
    case 'n': return U.num(v, { required: req, name: label });
    case 'c': return U.cents(v, { required: req, name: label });
    case 'b': return U.bool(v);
    case 'd': return U.date(v || null, { required: req, name: label });
    case 'dt': {
      if (!v) { if (req) throw H.bad(`${label} obbligatorio`); return null; }
      const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(String(v));
      if (!m) throw H.bad(`${label} non valido`);
      return U.localToUtc(m[1], m[2]);
    }
    case 'ia': return (Array.isArray(v) ? v : String(v || '').split(',').filter(Boolean)).map(x => U.int(x, { min: 1, name: label }));
    case 'e': if (v === null || v === '') { if (req) throw H.bad(`${label} obbligatorio`); return null; } return U.oneOf(v, list, label);
    default: throw new Error('tipo sconosciuto ' + base);
  }
}

function pick(spec, body, { creating }) {
  const out = {};
  const all = { ...spec.fields, ...(creating ? spec.createOnly || {} : {}) };
  for (const [k, type] of Object.entries(all)) {
    if (creating || body[k] !== undefined) {
      const v = coerce(type, body[k], k);
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

async function fkCheck(tenantId, data) {
  const map = { category_id: 'service_categories', supplier_id: 'suppliers', service_id: 'services', staff_id: 'staff', customer_id: 'customers' };
  for (const [col, table] of Object.entries(map)) {
    if (data[col]) {
      const ok = await db.one(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND id=$2`, [tenantId, data[col]]);
      if (!ok) throw H.bad(`Riferimento non valido: ${col}`);
    }
  }
}

async function withServiceRelations(tenantId, rows) {
  if (!rows.length) return rows;
  const ids = rows.map(row => row.id);
  const [related, mandatory, staffLinks] = await Promise.all([
    db.many(
      `SELECT s.id,
              COALESCE(array_agg(DISTINCT r.id ORDER BY r.id) FILTER (WHERE r.id IS NOT NULL), '{}'::int[]) AS related_service_ids
         FROM services s
         LEFT JOIN service_relations sr ON sr.service_id=s.id OR sr.related_service_id=s.id
         LEFT JOIN services r
           ON r.id=CASE WHEN sr.service_id=s.id THEN sr.related_service_id ELSE sr.service_id END
          AND r.tenant_id=s.tenant_id
        WHERE s.tenant_id=$1 AND s.id=ANY($2::int[])
        GROUP BY s.id`,
      [tenantId, ids],
    ),
    db.many(
      `SELECT mr.service_id, mr.required_service_id
         FROM service_mandatory_relations mr
         JOIN services s ON s.id=mr.service_id AND s.tenant_id=$1
         JOIN services r ON r.id=mr.required_service_id AND r.tenant_id=$1
        WHERE mr.service_id=ANY($2::int[])
        ORDER BY mr.service_id, mr.sort, mr.required_service_id`,
      [tenantId, ids],
    ),
    db.many(
      `SELECT ss.service_id, ss.staff_id, ss.online_bookable
         FROM staff_services ss
         JOIN services s ON s.id=ss.service_id AND s.tenant_id=$1
         JOIN staff st ON st.id=ss.staff_id AND st.tenant_id=$1
        WHERE ss.service_id=ANY($2::int[])
        ORDER BY ss.service_id, ss.staff_id`,
      [tenantId, ids],
    ),
  ]);
  const byId = new Map(related.map(row => [row.id, row.related_service_ids]));
  const mandById = new Map();
  for (const m of mandatory) {
    if (!mandById.has(m.service_id)) mandById.set(m.service_id, []);
    mandById.get(m.service_id).push(m.required_service_id);
  }
  const staffById = new Map();
  for (const st of staffLinks) {
    if (!staffById.has(st.service_id)) staffById.set(st.service_id, []);
    staffById.get(st.service_id).push({ staff_id: st.staff_id, online_bookable: !!st.online_bookable });
  }
  return require('../lib/service-pricing').attach(db, tenantId, rows.map(row => ({
    ...row,
    related_service_ids: byId.get(row.id) || [],
    mandatory_service_ids: mandById.get(row.id) || [],
    staff_assignments: staffById.get(row.id) || [],
  })));
}

function prepareServiceExtra(raw, data, creating) {
  const pricing = require('../lib/service-pricing');
  if (data.short_name !== undefined && data.short_name !== null) {
    const clean = String(data.short_name).trim().toUpperCase();
    if (clean && (clean.length < 2 || clean.length > 4)) throw H.bad('Il nome abbreviato deve avere da 2 a 4 lettere');
    data.short_name = clean || null;
  }
  if (data.color !== undefined && data.color !== null) {
    const c = String(data.color).trim();
    if (c && !/^#[0-9a-fA-F]{6}$/.test(c)) throw H.bad('Colore del servizio non valido');
    data.color = c || null;
  }
  if (data.gender && creating && !raw.audience) {
    data.audience = data.gender === 'uomo' ? 'uomo' : 'donna';
  }
  if (raw.has_variants !== undefined || raw.variants !== undefined) {
    const enabled = raw.has_variants !== undefined ? U.bool(raw.has_variants) : false;
    data.has_variants = enabled;
    data.variants = JSON.stringify(pricing.normalizeVariants(raw.variants || [], enabled));
  }
  if (Array.isArray(raw.staff_assignments)) {
    data.staff_restricted = true;
  }
}

async function saveServiceExtras(c, tenantId, serviceId, raw) {
  if (Array.isArray(raw.mandatory_service_ids)) {
    const reqIds = [...new Set(raw.mandatory_service_ids.map(v => U.int(v, { min: 1, name: 'Servizio correlato obbligatorio' })))];
    if (reqIds.includes(serviceId)) throw H.bad('Un servizio non può essere correlato obbligatorio a sé stesso');
    if (reqIds.length > 20) throw H.bad('Troppi servizi correlati obbligatori');
    if (reqIds.length) {
      const valid = await c.many('SELECT id FROM services WHERE tenant_id=$1 AND id=ANY($2::int[])', [tenantId, reqIds]);
      if (valid.length !== reqIds.length) throw H.bad('Uno o più servizi correlati non appartengono a questo salone');
    }
    await c.query('DELETE FROM service_mandatory_relations WHERE service_id=$1', [serviceId]);
    for (const [sort, rid] of reqIds.entries()) {
      await c.query('INSERT INTO service_mandatory_relations(service_id,required_service_id,sort) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [serviceId, rid, sort]);
    }
  }
  if (Array.isArray(raw.staff_assignments)) {
    const entries = raw.staff_assignments.filter(x => x && x.enabled !== false).map(x => ({
      staff_id: U.int(x.staff_id, { min: 1, required: true, name: 'Operatore' }),
      online_bookable: x.online_bookable !== false,
    }));
    if (entries.length) {
      const validStaff = await c.many('SELECT id FROM staff WHERE tenant_id=$1 AND id=ANY($2::int[])', [tenantId, entries.map(e => e.staff_id)]);
      if (validStaff.length !== new Set(entries.map(e => e.staff_id)).size) throw H.bad('Uno o più operatori non appartengono a questo salone');
    }
    await c.query('DELETE FROM staff_services WHERE service_id=$1', [serviceId]);
    for (const e of entries) {
      await c.query('INSERT INTO staff_services(staff_id,service_id,online_bookable) VALUES($1,$2,$3) ON CONFLICT(staff_id,service_id) DO UPDATE SET online_bookable=EXCLUDED.online_bookable', [e.staff_id, serviceId, e.online_bookable]);
    }
  }
}

function dbError(e) {
  if (e.code === '23503') return H.conflict('Elemento collegato ad altri dati: disattivalo invece di eliminarlo.');
  if (e.code === '23505') return H.conflict('Valore già esistente (duplicato).');
  if (e.code === '23514') return H.bad('Valori non coerenti: verifica i dati inseriti.');
  return e;
}

async function audit(req, action, entity, id, data) {
  await db.query('INSERT INTO audit_log(tenant_id, user_id, action, entity, entity_id, data, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [req.tenant.id, req.user && req.user.id, action, entity, id ? String(id) : null, data || null, req.ip]);
}

function getRes(name) { const s = RES[name]; if (!s) throw H.notFound('Risorsa inesistente'); return s; }

module.exports = function (r) {
  r.get('/api/admin/r/:res', async req => {
    const s = getRes(req.params.res);
    auth.require(req.user, s.read, s.perm,...(req.params.res==='products'?['cash.use']:[]));
    if(policy.ownCalendar(req.user)&&!['categories','services'].includes(req.params.res))throw H.forbidden();
    const params = [req.tenant.id];
    let where = 'tenant_id=$1';
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      where += ` AND (${s.search.map(c => `${c}::text ILIKE $${params.length}`).join(' OR ')})`;
    }
    if (req.query.active === '1' && s.fields.active) where += ' AND active';
    if (req.params.res === 'absences' && req.query.future === '1') where += ' AND ends_at > now()';
    // Il magazzino ripreso da B-Vanity supera i 2.700 prodotti (uno per sede): l'elenco prodotti arriva intero.
    const maxRows = req.params.res === 'products' ? 6000 : 2000;
    const limit = Math.min(U.int(req.query.limit || (req.params.res === 'products' ? maxRows : 500), { min: 1, max: maxRows }), maxRows);
    let rows=await db.many(`SELECT * FROM ${s.table} WHERE ${where} ORDER BY ${s.order} LIMIT ${limit}`, params);
    if(req.params.res==='services') rows=await withServiceRelations(req.tenant.id,rows);
    return rows.map(row=>{
      if(req.params.res==='services')return policy.catalog(req.user,row);
      if(req.params.res==='products'&&!policy.owner(req.user)){const {cost_cents,...safe}=row;return safe;}
      return row;
    });
  });

  r.get('/api/admin/r/:res/:id', async req => {
    const s = getRes(req.params.res);
    auth.require(req.user, s.read, s.perm,...(req.params.res==='products'?['cash.use']:[]));
    if(policy.ownCalendar(req.user)&&!['categories','services'].includes(req.params.res))throw H.forbidden();
    const row = await db.one(`SELECT * FROM ${s.table} WHERE tenant_id=$1 AND id=$2`, [req.tenant.id, U.int(req.params.id)]);
    if (!row) throw H.notFound();
    if(req.params.res==='services')return policy.catalog(req.user,(await withServiceRelations(req.tenant.id,[row]))[0]);
    if(req.params.res==='products'&&!policy.owner(req.user)){const {cost_cents,...safe}=row;return safe;}
    return row;
  });

  r.post('/api/admin/r/:res', async req => {
    const s = getRes(req.params.res);
    auth.require(req.user, s.perm);
    const raw=await H.parseJson(req);
    const prepared = req.params.res==='services'?require('../lib/service-pricing').timing(raw):raw;
    if (req.params.res==='services' && !prepared.audience && prepared.gender) prepared.audience = prepared.gender === 'uomo' ? 'uomo' : 'donna';
    const data = pick(s, prepared, { creating: true });
    if(req.params.res==='services'){
      for(const key of ['processing_start_min','processing_min','buffer_min','sort'])if(data[key]===null||data[key]===undefined)data[key]=0;
      prepareServiceExtra(raw, data, true);
    }
    await fkCheck(req.tenant.id, data);
    if (req.params.res === 'giftcards') { data.code = U.giftCode(); data.balance_cents = data.initial_cents; }
    if (req.params.res === 'absences' && data.ends_at <= data.starts_at) throw H.bad('La fine deve essere successiva all’inizio');
    if (req.params.res === 'promotions' && data.code) data.code = data.code.toUpperCase();
    const cols = Object.keys(data);
    try {
      const row = await db.tx(async c => {
        const row = await c.one(`INSERT INTO ${s.table}(tenant_id, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => '$' + (i + 2)).join(',')}) RETURNING *`,
          [req.tenant.id, ...cols.map(k => data[k])]);
        if (req.params.res === 'services') await saveServiceExtras(c, req.tenant.id, row.id, raw);
        if (req.params.res === 'products' && row.stock) {
          await c.query(`INSERT INTO stock_movements(tenant_id, product_id, qty, kind, note, user_id, unit_cost_cents) VALUES ($1,$2,$3,'carico','Giacenza iniziale',$4,$5)`,
            [req.tenant.id, row.id, row.stock, req.user.id, row.cost_cents]);
        }
        return row;
      });
      await audit(req, 'create', req.params.res, row.id);
      if (req.params.res === 'absences') events.publish(req.tenant.id, 'appointments', {});
      return req.params.res === 'services' ? (await withServiceRelations(req.tenant.id, [row]))[0] : row;
    } catch (e) { throw dbError(e); }
  });

  r.put('/api/admin/r/:res/:id', async req => {
    const s = getRes(req.params.res);
    auth.require(req.user, s.perm);
    if(req.params.res==='expenses'&&await db.one('SELECT id FROM expenses WHERE tenant_id=$1 AND id=$2 AND cash_movement_id IS NOT NULL',[req.tenant.id,U.int(req.params.id)]))throw H.conflict('Spesa collegata alla cassa: correggi con un movimento tracciato, non riscrivere lo storico.');
    const raw=await H.parseJson(req);
    const data = pick(s, req.params.res==='services'?require('../lib/service-pricing').timing(raw):raw, { creating: false });
    if (req.params.res === 'services') prepareServiceExtra(raw, data, false);
    await fkCheck(req.tenant.id, data);
    if (req.params.res === 'promotions' && data.code) data.code = data.code.toUpperCase();
    const cols = Object.keys(data);
    const hasServiceExtras = req.params.res === 'services' && (Array.isArray(raw.mandatory_service_ids) || Array.isArray(raw.staff_assignments));
    if (!cols.length && !hasServiceExtras) throw H.bad('Nessun dato da aggiornare');
    try {
      const targetId = U.int(req.params.id);
      const update=q=>cols.length
        ? q.one(`UPDATE ${s.table} SET ${cols.map((k, i) => `${k}=$${i + 3}`).join(',')} WHERE tenant_id=$1 AND id=$2 RETURNING *`,
            [req.tenant.id, targetId, ...cols.map(k => data[k])])
        : q.one(`SELECT * FROM ${s.table} WHERE tenant_id=$1 AND id=$2`, [req.tenant.id, targetId]);
      const row=req.params.res==='services'?await db.tx(async q=>{
        await q.query('SELECT id FROM services WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenant.id,targetId]);
        await require('../lib/service-timings').preserveLegacy(q,req.tenant.id,targetId);
        const updatedRow = await update(q);
        if (updatedRow) await saveServiceExtras(q, req.tenant.id, targetId, raw);
        return updatedRow;
      }):await update(db);
      if (!row) throw H.notFound();
      if (req.params.res === 'absences' && row.ends_at <= row.starts_at) throw H.bad('La fine deve essere successiva all’inizio');
      await audit(req, 'update', req.params.res, row.id);
      if (req.params.res === 'absences') events.publish(req.tenant.id, 'appointments', {});
      return req.params.res === 'services' ? (await withServiceRelations(req.tenant.id, [row]))[0] : row;
    } catch (e) { throw dbError(e); }
  });

  r.put('/api/admin/services/:id/related', async req => {
    auth.require(req.user, 'services.manage');
    const id = U.int(req.params.id, { min: 1 });
    const service = await db.one('SELECT id, audience FROM services WHERE tenant_id=$1 AND id=$2', [req.tenant.id, id]);
    if (!service) throw H.notFound('Servizio non trovato');
    const body = await H.parseJson(req);
    if (!Array.isArray(body.related_service_ids)) throw H.bad('Selezione servizi non valida');
    if (body.related_service_ids.length > 100) throw H.bad('Puoi abbinare al massimo 100 servizi');
    const relatedIds = [...new Set(body.related_service_ids.map(value => U.int(value, { min: 1, name: 'Servizio correlato' })))].sort((a,b) => a-b);
    if (relatedIds.includes(id)) throw H.bad('Un servizio non può essere abbinato a sé stesso');
    const related = relatedIds.length
      ? await db.many('SELECT id, audience FROM services WHERE tenant_id=$1 AND id=ANY($2::int[])', [req.tenant.id, relatedIds])
      : [];
    if (related.length !== relatedIds.length) throw H.bad('Uno o più servizi non appartengono a questo salone');
    if (related.some(row => row.audience !== service.audience)) throw H.bad('Abbina servizi della stessa categoria di clientela');
    await db.tx(async c => {
      await c.query('DELETE FROM service_relations WHERE service_id=$1 OR related_service_id=$1', [id]);
      for (const relatedId of relatedIds) {
        await c.query(
          'INSERT INTO service_relations(service_id,related_service_id) VALUES ($1,$2),($2,$1) ON CONFLICT DO NOTHING',
          [id, relatedId],
        );
      }
    });
    await audit(req, 'update', 'services', id, { related_service_ids: relatedIds });
    return { related_service_ids: relatedIds };
  });

  r.delete('/api/admin/r/:res/:id', async req => {
    const s = getRes(req.params.res);
    auth.require(req.user, s.perm);
    if(req.params.res==='expenses'&&await db.one('SELECT id FROM expenses WHERE tenant_id=$1 AND id=$2 AND cash_movement_id IS NOT NULL',[req.tenant.id,U.int(req.params.id)]))throw H.conflict('Spesa collegata alla cassa: non è eliminabile dallo storico.');
    try {
      const row = await db.one(`DELETE FROM ${s.table} WHERE tenant_id=$1 AND id=$2 RETURNING id`, [req.tenant.id, U.int(req.params.id)]);
      if (!row) throw H.notFound();
      await audit(req, 'delete', req.params.res, row.id);
      if (req.params.res === 'absences') events.publish(req.tenant.id, 'appointments', {});
      return { ok: true };
    } catch (e) { throw dbError(e); }
  });

  // ---------------- Staff (con servizi abilitati e turni) ----------------
  r.get('/api/admin/staff', async req => {
    auth.require(req.user, 'agenda.view');
    const rows=await db.many(`SELECT s.*, COALESCE(array_agg(ss.service_id) FILTER (WHERE ss.service_id IS NOT NULL), '{}') AS service_ids
                      FROM staff s LEFT JOIN staff_services ss ON ss.staff_id=s.id WHERE s.tenant_id=$1 AND ($2::int IS NULL OR s.id=$2) GROUP BY s.id ORDER BY s.sort, s.id`, [req.tenant.id,policy.ownCalendar(req.user)?req.user.staff_id||-1:null]);
    return rows.map(s=>policy.owner(req.user)?s:{id:s.id,location_id:s.location_id,name:s.name,color:s.color,schedule:s.schedule,active:s.active,service_ids:s.service_ids,photo_url:s.photo_url});
  });
  async function saveStaff(req, id) {
    auth.require(req.user, 'staff.manage');
    const b = await H.parseJson(req);
    const schedule = {};
    if (b.schedule && typeof b.schedule === 'object') {
      for (const [d, list] of Object.entries(b.schedule)) {
        if (!/^[0-6]$/.test(d)) continue;
        if (list === null) continue; // segue l'orario del salone
        if (!Array.isArray(list)) throw H.bad('Turni non validi');
        schedule[d] = list.map(([a, z]) => {
          if (!U.TIME_RE.test(a) || !U.TIME_RE.test(z) || U.toMin(z) <= U.toMin(a)) throw H.bad('Orario turno non valido');
          return [a, z];
        });
      }
    }
    const f = {
      name: U.str(b.name, { required: true, max: 80, name: 'Nome' }), role_title: U.str(b.role_title, { max: 80 }), bio: U.str(b.bio, { max: 2000 }),
      specialties: U.str(b.specialties, { max: 300 }), photo_url: U.str(b.photo_url, { max: 500 }), phone: U.str(b.phone, { max: 30 }),
      email: U.email(b.email), color: /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : '#b08968',
      commission_pct: U.num(b.commission_pct || 0, { min: 0, max: 100 }), online_bookable: U.bool(b.online_bookable), show_on_site: U.bool(b.show_on_site),
      active: b.active === undefined ? true : U.bool(b.active), sort: U.int(b.sort || 0),
    };
    const serviceIds = (b.service_ids || []).map(x => U.int(x, { min: 1 }));
    // Salone dell'operatore: undefined = invariato, vuoto = nessuno, altrimenti una sede del salone.
    let locationId;
    if (b.location_id !== undefined) {
      locationId = b.location_id === null || b.location_id === '' ? null : U.int(b.location_id, { min: 1, name: 'Salone' });
      if (locationId && !await db.one('SELECT id FROM locations WHERE tenant_id=$1 AND id=$2', [req.tenant.id, locationId])) throw H.bad('Salone non valido');
    }
    return db.tx(async c => {
      let row;
      const vals = [f.name, f.role_title, f.bio, f.specialties, f.photo_url, f.phone, f.email, f.color, schedule, f.commission_pct, f.online_bookable, f.show_on_site, f.active, f.sort];
      if (id) {
        row = await c.one(`UPDATE staff SET name=$3, role_title=$4, bio=$5, specialties=$6, photo_url=$7, phone=$8, email=$9, color=$10, schedule=$11,
                             commission_pct=$12, online_bookable=$13, show_on_site=$14, active=$15, sort=$16 WHERE tenant_id=$1 AND id=$2 RETURNING *`, [req.tenant.id, id, ...vals]);
        if (!row) throw H.notFound();
        if (locationId !== undefined) row = await c.one('UPDATE staff SET location_id=$3 WHERE tenant_id=$1 AND id=$2 RETURNING *', [req.tenant.id, id, locationId]);
      } else {
        row = await c.one(`INSERT INTO staff(tenant_id, name, role_title, bio, specialties, photo_url, phone, email, color, schedule, commission_pct, online_bookable, show_on_site, active, sort)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`, [req.tenant.id, ...vals]);
        if (locationId) row = await c.one('UPDATE staff SET location_id=$2 WHERE id=$1 RETURNING *', [row.id, locationId]);
      }
      await c.query('DELETE FROM staff_services WHERE staff_id=$1', [row.id]);
      if (serviceIds.length) {
        const valid = await c.many('SELECT id FROM services WHERE tenant_id=$1 AND id = ANY($2::int[])', [req.tenant.id, serviceIds]);
        for (const s of valid) await c.query('INSERT INTO staff_services(staff_id, service_id) VALUES ($1,$2)', [row.id, s.id]);
      }
      events.publish(req.tenant.id, 'appointments', {});
      return row;
    });
  }
  r.post('/api/admin/staff', req => saveStaff(req, null));
  r.put('/api/admin/staff/:id', req => saveStaff(req, U.int(req.params.id, { min: 1 })));
  r.delete('/api/admin/staff/:id', async req => {
    auth.require(req.user, 'staff.manage');
    try {
      const row = await db.one('DELETE FROM staff WHERE tenant_id=$1 AND id=$2 RETURNING id', [req.tenant.id, U.int(req.params.id)]);
      if (!row) throw H.notFound();
      return { ok: true };
    } catch (e) { throw dbError(e); }
  });

  // ---------------- Utenti e ruoli ----------------
  r.get('/api/admin/users', async req => {
    auth.require(req.user, 'users.manage');
    return db.many('SELECT id, username, email, display_name, COALESCE(access_level,role) role, staff_id, active, last_login_at, created_at FROM users WHERE tenant_id=$1 ORDER BY id', [req.tenant.id]);
  });
  async function saveUser(req, id) {
    auth.require(req.user, 'users.manage');
    const b = await H.parseJson(req);
    const f = {
      username: U.str(b.username, { required: true, max: 60, min: 3, name: 'Utente' }), email: U.email(b.email),
      display_name: U.str(b.display_name, { max: 80 }), role: U.oneOf(b.role, Object.keys(auth.PERMS), 'Ruolo'),
      staff_id: b.staff_id ? U.int(b.staff_id, { min: 1 }) : null, active: b.active === undefined ? true : U.bool(b.active),
    };
    if (f.staff_id) await fkCheck(req.tenant.id, { staff_id: f.staff_id });
    if(['base','operator'].includes(f.role)&&!f.staff_id)throw H.bad('Collega un operatore al calendario personale');
    const accessLevel=f.role==='base'?'base':null;
    if(accessLevel)f.role='operator';
    const pw = b.password ? U.str(b.password, { min: 5, max: 200, name: 'Password' }) : null;
    try {
      return await db.tx(async c => {
        let row;
        if (id) {
          row = await c.one(`UPDATE users SET username=$3, email=$4, display_name=$5, role=$6, staff_id=$7, active=$8,access_level=$9 WHERE tenant_id=$1 AND id=$2 RETURNING id`,
            [req.tenant.id, id, f.username, f.email, f.display_name, f.role, f.staff_id, f.active,accessLevel]);
          if (!row) throw H.notFound();
          if (pw) { await c.query('UPDATE users SET password_hash=$2 WHERE id=$1', [id, auth.hashPassword(pw)]); await c.query('DELETE FROM sessions WHERE user_id=$1 AND user_id<>$2', [id, req.user.id]); }
          if (!f.active) await c.query('DELETE FROM sessions WHERE user_id=$1', [id]);
        } else {
          if (!pw) throw H.bad('Password obbligatoria per il nuovo utente');
          row = await c.one(`INSERT INTO users(tenant_id, username, email, display_name, role, staff_id, active, password_hash,access_level) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
            [req.tenant.id, f.username, f.email, f.display_name, f.role, f.staff_id, f.active, auth.hashPassword(pw),accessLevel]);
        }
        const admins = await c.one(`SELECT count(*)::int n FROM users WHERE tenant_id=$1 AND role='admin' AND active`, [req.tenant.id]);
        if (!admins.n) throw H.bad('Deve rimanere almeno un amministratore attivo');
        await c.query('INSERT INTO audit_log(tenant_id, user_id, action, entity, entity_id, ip) VALUES ($1,$2,$3,$4,$5,$6)', [req.tenant.id, req.user.id, id ? 'update' : 'create', 'user', String(row.id), req.ip]);
        return { ok: true, id: row.id };
      });
    } catch (e) { throw dbError(e); }
  }
  r.post('/api/admin/users', req => saveUser(req, null));
  r.put('/api/admin/users/:id', req => saveUser(req, U.int(req.params.id, { min: 1 })));
  r.delete('/api/admin/users/:id', async req => {
    auth.require(req.user, 'users.manage');
    const id = U.int(req.params.id, { min: 1 });
    if (id === req.user.id) throw H.bad('Non puoi eliminare il tuo utente');
    await db.tx(async c => {
      await c.query('DELETE FROM users WHERE tenant_id=$1 AND id=$2', [req.tenant.id, id]);
      const admins = await c.one(`SELECT count(*)::int n FROM users WHERE tenant_id=$1 AND role='admin' AND active`, [req.tenant.id]);
      if (!admins.n) throw H.bad('Deve rimanere almeno un amministratore attivo');
    });
    return { ok: true };
  });

  // ---------------- Impostazioni ----------------
  r.get('/api/admin/settings', async req => {
    auth.require(req.user, 'settings.manage','settings.hours');
    const t = await tenants.byId(req.tenant.id);
    return { name: t.name, settings: t.settings, modules: t.modules, is_demo: t.is_demo, providers: notifications.providers(),
      domains: auth.can(req.user, 'settings.manage') ? await db.many('SELECT host FROM domains WHERE tenant_id=$1', [t.id]) : [] };
  });
  const SETTINGS_PERM = { brand: 'settings.manage', contact: 'settings.manage', hours: 'settings.hours', special_openings: 'settings.hours', booking: 'settings.hours', site: 'site.manage',
    notifications: 'notifications.manage', loyalty: 'marketing.manage', payments: 'settings.manage', crm: 'settings.manage' };
  r.put('/api/admin/settings', async req => {
    // Controllo iniziale: senza login o senza alcun permesso sulle impostazioni non si arriva alla scrittura.
    auth.require(req.user, ...new Set(Object.values(SETTINGS_PERM)));
    const b = await H.parseJson(req, 200000);
    const t = await tenants.byId(req.tenant.id);
    const next = { ...(await db.one('SELECT settings FROM tenants WHERE id=$1', [t.id])).settings };
    for (const [section, val] of Object.entries(b.settings || {})) {
      if (!SETTINGS_PERM[section]) throw H.bad(`Sezione sconosciuta: ${section}`);
      auth.require(req.user, SETTINGS_PERM[section]);
      if (typeof val !== 'object' || val === null) throw H.bad('Formato impostazioni non valido');
      if (section === 'hours') {
        for (const [d, list] of Object.entries(val)) {
          if (!/^[0-6]$/.test(d) || !Array.isArray(list)) throw H.bad('Orari non validi');
          for (const [a, z] of list) if (!U.TIME_RE.test(a) || !U.TIME_RE.test(z) || U.toMin(z) <= U.toMin(a)) throw H.bad('Fascia oraria non valida');
        }
        next.hours = val;
      } else if (section === 'special_openings') {
        if (!Array.isArray(val) || val.length > 200) throw H.bad('Aperture straordinarie non valide');
        const byDate = new Map();
        for (const item of val) {
          if (!item || typeof item !== 'object') throw H.bad('Apertura straordinaria non valida');
          const date = U.date(item.date, { required: true, name: 'Data apertura straordinaria' });
          const open = String(item.open || '').trim(), close = String(item.close || '').trim();
          if (!U.TIME_RE.test(open) || !U.TIME_RE.test(close) || U.toMin(close) <= U.toMin(open)) throw H.bad(`Fascia oraria non valida per ${date}`);
          byDate.set(date, { date, open, close, note: U.str(item.note, { max: 140 }) || '' });
        }
        next.special_openings = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
      } else {
        const def = tenants.DEFAULT_SETTINGS[section];
        const clean = {};
        for (const [k, v] of Object.entries(val)) {
          if (!(k in def)) continue;
          const dv = def[k];
          if (typeof dv === 'boolean') clean[k] = U.bool(v);
          else if (typeof dv === 'number' || (dv === null && typeof v === 'number')) clean[k] = v === '' || v === null ? null : U.num(v, { name: k });
          else if (Array.isArray(dv)) clean[k] = Array.isArray(v) ? v.map(x => String(x).slice(0, 50)) : dv;
          else clean[k] = v === null ? '' : String(v).slice(0, 20000);
        }
        if (section === 'brand') for (const k of ['primary', 'accent', 'background']) if (clean[k] && !/^#[0-9a-fA-F]{6}$/.test(clean[k])) throw H.bad('Colore non valido');
        next[section] = { ...(next[section] || {}), ...clean };
      }
    }
    let name = t.name;
    if (b.name !== undefined) { auth.require(req.user, 'settings.manage'); name = U.str(b.name, { required: true, max: 120, name: 'Nome salone' }); }
    let modules = t.modules;
    if (b.modules) {
      auth.require(req.user, 'settings.manage');
      modules = { ...t.modules };
      for (const k of Object.keys(tenants.DEFAULT_MODULES)) if (k in b.modules) modules[k] = U.bool(b.modules[k]);
    }
    await db.query('UPDATE tenants SET settings=$2, modules=$3, name=$4 WHERE id=$1', [t.id, next, modules, name]);
    if (b.domains && auth.can(req.user, 'settings.manage')) {
      await db.tx(async c => {
        await c.query('DELETE FROM domains WHERE tenant_id=$1', [t.id]);
        for (const h of b.domains.map(x => String(x).trim().toLowerCase()).filter(x => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(x))) {
          await c.query('INSERT INTO domains(host, tenant_id) VALUES ($1,$2) ON CONFLICT (host) DO NOTHING', [h, t.id]);
        }
      });
    }
    tenants.invalidate();
    await audit(req, 'settings', 'tenant', t.id, { sections: Object.keys(b.settings || {}) });
    return { ok: true };
  });

  // ---------------- Upload immagini ----------------
  r.post('/api/admin/media', async req => {
    auth.require(req.user, 'site.manage', 'staff.manage', 'clients.edit', 'settings.manage');
    const mime = String(req.headers['content-type'] || '').split(';')[0];
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'].includes(mime)) throw H.bad('Formato immagine non supportato (JPG, PNG, WEBP)');
    const buf = await H.readBody(req, 5 * 1024 * 1024);
    if (!buf.length) throw H.bad('File vuoto');
    // verifica firma del file (non solo il content-type dichiarato)
    const sig = buf.subarray(0, 12).toString('hex');
    const okSig = (mime === 'image/jpeg' && sig.startsWith('ffd8')) || (mime === 'image/png' && sig.startsWith('89504e47')) ||
      (mime === 'image/webp' && buf.subarray(8, 12).toString() === 'WEBP') || (mime === 'image/gif' && sig.startsWith('474946')) ||
      (mime === 'image/svg+xml' && /<svg[\s>]/i.test(buf.toString('utf8', 0, 2000)) && !/<script|on\w+\s*=|javascript:|<foreignObject|<iframe|<embed|<object|<!ENTITY/i.test(buf.toString('utf8')));
    if (!okSig) throw H.bad('Il file non sembra un’immagine valida');
    const isPrivate = req.query.private === '1';
    const row = await db.one('INSERT INTO media(tenant_id, mime, size, data, is_private) VALUES ($1,$2,$3,$4,$5) RETURNING id', [req.tenant.id, mime, buf.length, buf, isPrivate]);
    return { id: row.id, url: `/api/media/${row.id}` };
  });

  // ---------------- Notifiche ----------------
  r.get('/api/admin/notifications/templates', async req => {
    auth.require(req.user, 'notifications.manage');
    await notifications.ensureTemplates(req.tenant.id);
    const rows = await db.many('SELECT * FROM notification_templates WHERE tenant_id=$1 ORDER BY key, channel', [req.tenant.id]);
    return rows.map(r => ({ ...r, label: (notifications.TEMPLATE_META[r.key] || {}).label || r.key, marketing: !!(notifications.TEMPLATE_META[r.key] || {}).marketing }));
  });
  r.put('/api/admin/notifications/templates/:id', async req => {
    auth.require(req.user, 'notifications.manage');
    const b = await H.parseJson(req);
    const row = await db.one(`UPDATE notification_templates SET subject=$3, body=$4, active=$5, wa_template=$6 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [req.tenant.id, U.int(req.params.id), U.str(b.subject, { max: 200 }), U.str(b.body, { required: true, max: 2000, name: 'Testo' }), U.bool(b.active), U.str(b.wa_template, { max: 100 })]);
    if (!row) throw H.notFound();
    return row;
  });
  r.get('/api/admin/notifications/log', async req => {
    auth.require(req.user, 'notifications.manage');
    return db.many(`SELECT l.*, c.first_name, c.last_name FROM notification_log l LEFT JOIN customers c ON c.id=l.customer_id
                     WHERE l.tenant_id=$1 ORDER BY l.created_at DESC LIMIT 300`, [req.tenant.id]);
  });
  r.post('/api/admin/notifications/test', async req => {
    auth.require(req.user, 'notifications.manage');
    const b = await H.parseJson(req);
    const fake = { id: null, first_name: 'Test', last_name: '', email: U.email(b.email), phone: U.str(b.phone, { max: 30 }), consent_marketing: true };
    const t = await tenants.byId(req.tenant.id);
    const forced = { ...t, settings: { ...t.settings, notifications: { ...t.settings.notifications, email_enabled: !!fake.email, whatsapp_enabled: !!fake.phone } } };
    return notifications.notify(forced, 'promo', { customer: fake, vars: { titolo: 'Messaggio di prova', messaggio: 'questo è un messaggio di prova del gestionale.' } });
  });
  // Campagna promozionale ai clienti con consenso marketing
  r.post('/api/admin/notifications/campaign', async req => {
    auth.require(req.user, 'marketing.manage');
    const b = await H.parseJson(req);
    const titolo = U.str(b.title, { required: true, max: 120, name: 'Titolo' });
    const messaggio = U.str(b.message, { required: true, max: 800, name: 'Messaggio' });
    const segment = b.segment || 'tutti';
    const t = await tenants.byId(req.tenant.id);
    const inactive = t.settings.crm.inactive_days || 60;
    let where = 'tenant_id=$1 AND consent_marketing AND NOT anonymized';
    if (segment === 'inattivi') where += ` AND (last_visit_at IS NULL OR last_visit_at < now() - interval '${parseInt(inactive, 10)} days')`;
    if (AUD.includes(segment)) where += ` AND audience='${segment}'`;
    const list = await db.many(`SELECT * FROM customers WHERE ${where} LIMIT 2000`, [t.id]);
    let count = 0;
    for (const c of list) { await notifications.notify(t, 'promo', { customer: c, vars: { titolo, messaggio } }); count++; }
    await audit(req, 'campaign', 'notifications', null, { segment, count });
    return { ok: true, recipients: count };
  });

  // ---------------- Lista d'attesa ----------------
  r.get('/api/admin/waitlist', async req => {
    auth.require(req.user, 'waitlist.manage');
    return db.many(`SELECT w.*, c.first_name, c.last_name, c.phone, c.email FROM waitlist w JOIN customers c ON c.id=w.customer_id
                     WHERE w.tenant_id=$1 AND ($2::text IS NULL OR w.status=$2) ORDER BY w.status, w.created_at`, [req.tenant.id, req.query.status || null]);
  });
  r.post('/api/admin/waitlist', async req => {
    auth.require(req.user, 'waitlist.manage');
    const b = await H.parseJson(req);
    const cid = U.int(b.customer_id, { required: true, min: 1, name: 'Cliente' });
    await fkCheck(req.tenant.id, { customer_id: cid, staff_id: b.staff_id || null });
    const from = U.date(b.date_from, { required: true }); const to = U.date(b.date_to || b.date_from, { required: true });
    if(to<from)throw H.bad('Intervallo date non valido');
    if(!Array.isArray(b.service_ids||[]))throw H.bad('Servizi non validi');
    if(b.service_ids?.length)await require('../lib/booking').loadServices(db,req.tenant.id,b.service_ids);
    const row=await db.one(`INSERT INTO waitlist(tenant_id, customer_id, service_ids, staff_id, date_from, date_to, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.tenant.id, cid, (b.service_ids || []).map(x => U.int(x, { min: 1 })), b.staff_id ? U.int(b.staff_id) : null, from, to, U.str(b.notes, { max: 500 })]);
    events.publish(req.tenant.id,'waitlist',{});return row;
  });
  r.put('/api/admin/waitlist/:id', async req => {
    auth.require(req.user, 'waitlist.manage');
    const b = await H.parseJson(req);
    const row = await db.one('UPDATE waitlist SET status=$3 WHERE tenant_id=$1 AND id=$2 RETURNING *', [req.tenant.id, U.int(req.params.id), U.oneOf(b.status, ['attesa', 'avvisato', 'prenotato', 'chiuso'], 'Stato')]);
    if (!row) throw H.notFound();
    events.publish(req.tenant.id,'waitlist',{});
    return row;
  });

  // ---------------- Eventi in tempo reale ----------------
  r.get('/api/admin/stream', async (req, res) => {
    auth.require(req.user, 'agenda.view');
    events.subscribe(req.tenant.id, req, res);
  });

  // ---------------- Dati dimostrativi ----------------
  r.post('/api/admin/demo/clear', async req => {
    auth.require(req.user, 'settings.manage');
    await db.tx(async c => {
      await c.query('DELETE FROM sales WHERE tenant_id=$1 AND (appointment_id IN (SELECT id FROM appointments WHERE tenant_id=$1 AND is_demo) OR customer_id IN (SELECT id FROM customers WHERE tenant_id=$1 AND is_demo))', [req.tenant.id]);
      await c.query('DELETE FROM appointments WHERE tenant_id=$1 AND is_demo', [req.tenant.id]);
      await c.query('DELETE FROM customers WHERE tenant_id=$1 AND is_demo', [req.tenant.id]);
      await c.query('UPDATE tenants SET is_demo=false WHERE id=$1', [req.tenant.id]);
    });
    tenants.invalidate();
    await audit(req, 'demo_clear', 'tenant', req.tenant.id);
    return { ok: true };
  });

  r.get('/api/admin/audit', async req => {
    auth.require(req.user, 'users.manage');
    return db.many(`SELECT a.*, u.username FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.tenant_id=$1 ORDER BY a.created_at DESC LIMIT 300`, [req.tenant.id]);
  });
};
module.exports.RES = RES;
module.exports.audit = audit;
module.exports.dbError = dbError;
