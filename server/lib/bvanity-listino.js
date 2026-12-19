'use strict';
/*
 * Importa una sola volta operatori, listini e chiusure ripresi dal vecchio gestionale (server/data/bvanity-listino.json).
 * I servizi precedenti non vengono cancellati: restano disattivati, così appuntamenti e storico già salvati non si rompono.
 * La versione importata è annotata in tenants.settings.imports.listino: con la stessa versione non rifà nulla.
 */
const db = require('./db');
const log = require('./log');
const DATA = require('../data/bvanity-listino.json');

const LOC_LABEL = { sa: "Sant'Agnello", meta: 'Meta' };
const SALON_HOURS = { 0: [], 1: [], 2: [['09:00', '19:30']], 3: [['09:00', '19:30']], 4: [['09:00', '19:30']], 5: [['09:00', '19:30']], 6: [['09:00', '19:00']] };
const WEEK = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };

function locationKey(name) { return /meta/i.test(name || '') ? 'meta' : 'sa'; }

async function apply(tenantId, { force = false } = {}) {
  const cur = await db.one('SELECT settings FROM tenants WHERE id=$1', [tenantId]);
  if (!cur || (!force && cur.settings?.imports?.listino === DATA.version)) return { skipped: true };
  return db.tx(async c => {
    const t = await c.one('SELECT settings FROM tenants WHERE id=$1 FOR UPDATE', [tenantId]);
    if (!t) return { skipped: true };
    if (!force && t.settings?.imports?.listino === DATA.version) return { skipped: true };

    const locs = await c.many('SELECT id, name FROM locations WHERE tenant_id=$1', [tenantId]);
    const locId = {};
    for (const l of locs) locId[locationKey(l.name)] = l.id;
    for (const [key, info] of Object.entries(DATA.locations)) {
      if (locId[key] && info.phone) await c.query('UPDATE locations SET phone=$3 WHERE tenant_id=$1 AND id=$2', [tenantId, locId[key], info.phone]);
    }

    // Operatori: aggiorna chi c'è già (stesso nome), crea gli altri. Il segnaposto iniziale di Meta viene disattivato.
    const staffId = {};
    for (const [sort, s] of DATA.staff.entries()) {
      const schedule = s.schedule === 'salon' ? SALON_HOURS : { ...WEEK, ...s.schedule };
      const loc = s.loc ? locId[s.loc] || null : null;
      const old = await c.one('SELECT id FROM staff WHERE tenant_id=$1 AND lower(name)=lower($2) ORDER BY id LIMIT 1', [tenantId, s.name]);
      const row = old
        ? await c.one(`UPDATE staff SET location_id=$3, color=$4, schedule=$5, online_bookable=$6, active=$7, sort=$8 WHERE id=$2 AND tenant_id=$1 RETURNING id`,
          [tenantId, old.id, loc, s.color, schedule, s.online, s.active, sort])
        : await c.one(`INSERT INTO staff(tenant_id, location_id, name, color, schedule, online_bookable, show_on_site, active, sort)
                       VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8) RETURNING id`, [tenantId, loc, s.name, s.color, schedule, s.online, s.active, sort]);
      staffId[s.name] = row.id;
    }
    await c.query(`UPDATE staff SET active=false, online_bookable=false WHERE tenant_id=$1 AND name='Operatore Meta'`, [tenantId]);

    // Listini: i servizi precedenti restano in archivio, non prenotabili.
    await c.query('UPDATE services SET active=false, online_bookable=false WHERE tenant_id=$1', [tenantId]);
    const maxSort = await c.one('SELECT COALESCE(MAX(sort),0)+1 AS n FROM service_categories WHERE tenant_id=$1', [tenantId]);
    let catSort = maxSort.n; let svcSort = 0; let created = 0;
    for (const key of ['sa', 'meta']) {
      const catIds = {};
      for (const [cat, name, dur, price, pStart, pMin, visible, disabled, , who, desc] of DATA.services[key]) {
        const catName = `${LOC_LABEL[key]} · ${cat}`;
        if (!catIds[catName]) {
          const ex = await c.one('SELECT id FROM service_categories WHERE tenant_id=$1 AND name=$2', [tenantId, catName]);
          catIds[catName] = ex ? ex.id : (await c.one('INSERT INTO service_categories(tenant_id, name, audience, sort) VALUES ($1,$2,$3,$4) RETURNING id',
            [tenantId, catName, 'donna', catSort])).id;
          await c.query('UPDATE service_categories SET sort=$2 WHERE id=$1', [catIds[catName], catSort++]);
        }
        const men = /uomo/i.test(cat) || /uomo/i.test(name);
        const processing = pMin > 0 ? [pStart, pMin] : [0, 0];
        const online = !!visible && !disabled && who.length > 0;
        const svc = await c.one(`INSERT INTO services(tenant_id, category_id, audience, gender, name, description, price_cents, price_from, duration_min,
                                   processing_start_min, processing_min, buffer_min, online_bookable, active, staff_restricted, sort)
                                 VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,0,$11,$12,true,$13) RETURNING id`,
          [tenantId, catIds[catName], men ? 'uomo' : 'donna', name, desc || null, Math.round(price * 100), /a partire da/i.test(desc || ''),
            dur, processing[0], processing[1], online, !disabled, svcSort++]);
        // Senza operatori indicati il servizio resta prenotabile solo dal salone, da chi lavora in quella sede.
        const doers = who.length ? who : DATA.staff.filter(s => s.loc === key && s.active).map(s => s.name);
        for (const n of doers) {
          if (staffId[n]) await c.query('INSERT INTO staff_services(staff_id, service_id, online_bookable) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [staffId[n], svc.id, online]);
        }
        created++;
      }
    }

    // Chiusure del salone già segnate nel vecchio gestionale (giornata intera, ora di Roma).
    for (const cl of DATA.closures) {
      const dup = await c.one(`SELECT id FROM absences WHERE tenant_id=$1 AND staff_id IS NULL AND kind='chiusura'
                                 AND starts_at=($2::date::timestamp AT TIME ZONE 'Europe/Rome')`, [tenantId, cl.date]);
      if (!dup) await c.query(`INSERT INTO absences(tenant_id, staff_id, kind, starts_at, ends_at, reason)
                                VALUES ($1, NULL, 'chiusura', $2::date::timestamp AT TIME ZONE 'Europe/Rome', ($2::date + 1)::timestamp AT TIME ZONE 'Europe/Rome', $3)`,
        [tenantId, cl.date, cl.reason]);
    }

    await c.query(`UPDATE tenants SET settings = jsonb_set(jsonb_set(settings, '{imports}', COALESCE(settings->'imports','{}'::jsonb)), '{imports,listino}', to_jsonb($2::text)) WHERE id=$1`,
      [tenantId, DATA.version]);
    log.info(`Listino ${DATA.version} importato: ${created} servizi, ${DATA.staff.length} operatori.`);
    return { created, staff: DATA.staff.length };
  });
}

module.exports = { apply, DATA };
