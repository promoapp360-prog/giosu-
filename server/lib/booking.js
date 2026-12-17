'use strict';
/*
 * Motore prenotazioni.
 * - Servizi consecutivi nella stessa prenotazione, con lo stesso operatore.
 * - Tempi di posa: durante la posa l'operatore è libero (non genera "busy block").
 * - Pausa/pulizia (buffer) dopo l'ultimo servizio.
 * - Orari salone ∩ turni operatore, meno assenze/chiusure e appuntamenti esistenti.
 * - Prenotazioni online e modifiche del cliente: mai sovrapposte (advisory lock per operatore + controllo su busy_blocks).
 * - Gestionale: il salone può sovrapporre appuntamenti sullo stesso operatore (doppioni), come nell'agenda che usa oggi.
 *   Ferie, permessi, chiusure e blocchi restano sempre protetti.
 */
const db = require('./db');
const { bad, conflict } = require('./http');
const U = require('./util');
const policy = require('./appointment-policy');

async function loadServices(q, tenantId, ids, { onlineOnly = false } = {}) {
  if (!Array.isArray(ids) || !ids.length) throw bad('Seleziona almeno un servizio');
  if (ids.length > 8) throw bad('Massimo 8 servizi per prenotazione');
  const clean = ids.map(x => U.int(x, { min: 1, name: 'Servizio' }));
  const rows = await q.many(`SELECT * FROM services WHERE tenant_id=$1 AND id = ANY($2::int[]) AND active`, [tenantId, clean]);
  const byId = new Map(rows.map(r => [r.id, r]));
  const list = clean.map(id => byId.get(id));
  if (list.some(s => !s)) throw bad('Servizio non disponibile');
  if (onlineOnly && list.some(s => !s.online_bookable || s.package_only)) throw bad('Uno dei servizi non è prenotabile online');
  return require('./service-pricing').attach(q,tenantId,list);
}

// Piano relativo (minuti dall'inizio): blocchi in cui l'operatore è occupato
function buildPlan(services) {
  let o = 0; const blocks = []; const items = [];
  for (const s of services) {
    const ps = s.processing_start_min || 0, pm = s.processing_min || 0, d = s.duration_min;
    if (pm > 0) {
      if (ps > 0) blocks.push([o, o + ps]);
      if (o + ps + pm < o + d) blocks.push([o + ps + pm, o + d]);
    } else blocks.push([o, o + d]);
    items.push({ service: s, start: o, end: o + d });
    o += d;
  }
  const buffer = services.length ? (services[services.length - 1].buffer_min || 0) : 0;
  if (blocks.length && buffer) blocks[blocks.length - 1] = [blocks[blocks.length - 1][0], blocks[blocks.length - 1][1] + buffer];
  else if (!blocks.length && buffer) blocks.push([o, o + buffer]);
  // unisci blocchi contigui
  const merged = [];
  for (const b of blocks.sort((a, c) => a[0] - c[0])) {
    const last = merged[merged.length - 1];
    if (last && b[0] <= last[1]) last[1] = Math.max(last[1], b[1]); else merged.push([...b]);
  }
  const price = services.reduce((a, s) => a + s.price_cents, 0);
  return { total: o, blocks: merged, items, buffer, price };
}

function intersect(a, b) {
  const out = [];
  for (const [s1, e1] of a) for (const [s2, e2] of b) {
    const s = Math.max(s1, s2), e = Math.min(e1, e2);
    if (e > s) out.push([s, e]);
  }
  return out;
}
const windowsToMin = list => (list || []).map(([a, b]) => [U.toMin(a), U.toMin(b)]).filter(([a, b]) => b > a);

function salonWindowsForDate(tenant, dateStr) {
  const specials = Array.isArray(tenant?.settings?.special_openings) ? tenant.settings.special_openings : [];
  const special = specials.find(s => s && s.date === dateStr && s.open && s.close);
  if (special) return windowsToMin([[special.open, special.close]]);
  const wd = U.weekdayOf(dateStr);
  return windowsToMin(tenant.settings.hours[wd] || tenant.settings.hours[String(wd)]);
}

function workingWindows(tenant, staff, dateStr) {
  const wd = U.weekdayOf(dateStr);
  const salon = salonWindowsForDate(tenant, dateStr);
  const sched = staff.schedule || {};
  const own = Object.prototype.hasOwnProperty.call(sched, String(wd)) ? windowsToMin(sched[String(wd)]) : salon;
  return intersect(salon, own);
}

function isWithinWorkingHours(tenant, staff, start, end) {
  const a = new Date(start), b = new Date(end);
  if (!Number.isFinite(+a) || !Number.isFinite(+b) || b <= a) return false;
  const from = U.localParts(a), to = U.localParts(b);
  const endMinute = to.date === from.date ? U.toMin(to.time)
    : to.date === U.addDays(from.date, 1) && to.time === '00:00' ? 1440 : -1;
  if (endMinute < 0) return false;
  const startMinute = U.toMin(from.time);
  return workingWindows(tenant, staff, from.date).some(([open, close]) =>
    startMinute >= open && endMinute <= close);
}
function assertWithinWorkingHours(tenant, staff, start, end) {
  if (!isWithinWorkingHours(tenant, staff, start, end))
    throw conflict('L’orario è fuori dal turno o dagli orari del salone. Se hai i permessi, puoi confermare esplicitamente una fascia fuori orario.');
}

async function staffCandidates(q, tenantId, services, staffId, { publicMode = false } = {}) {
  const params = [tenantId];
  let where = 'tenant_id=$1 AND active';
  if (staffId) { params.push(staffId); where += ` AND id=$${params.length}`; }
  const staff = await q.many(`SELECT * FROM staff WHERE ${where} ORDER BY sort, id`, params);
  if (!staff.length) return [];
  const svcIds = [...new Set(services.map(sv => sv.id).filter(Boolean))];
  const metaRows = svcIds.length
    ? await q.many('SELECT id, staff_restricted FROM services WHERE tenant_id=$1 AND id=ANY($2::int[])', [tenantId, svcIds])
    : [];
  const restrictedById = new Map(metaRows.map(r => [r.id, !!r.staff_restricted]));
  const links = await q.many(`SELECT staff_id, service_id, online_bookable FROM staff_services WHERE staff_id = ANY($1::int[])`, [staff.map(s => s.id)]);
  const map = new Map();
  links.forEach(l => {
    if (!map.has(l.staff_id)) map.set(l.staff_id, new Map());
    map.get(l.staff_id).set(l.service_id, l.online_bookable !== false);
  });
  const priced = await require('./service-pricing').attach(q, tenantId, services);
  return staff.filter(s => {
    const sm = map.get(s.id);
    const canAll = services.every(sv => {
      const restricted = sv.staff_restricted ?? restrictedById.get(sv.id) ?? false;
      if (restricted) {
        if (!sm || !sm.has(sv.id)) return false;
        return !publicMode || sm.get(sv.id) === true;
      }
      // Servizio legacy non ristretto: se ha una riga esplicita rispetta online_bookable, altrimenti è abilitato per tutti
      if (sm && sm.has(sv.id)) return !publicMode || sm.get(sv.id) === true;
      return true;
    });
    return canAll && priced.every(sv => !sv.operator_pricing_only || require('./service-pricing').price(sv, s.id) !== null);
  });
}

async function busyForDay(q, tenantId, staffIds, dayStart, dayEnd) {
  const blocks = await q.many(
    `SELECT staff_id, lower(during) AS s, upper(during) AS e FROM busy_blocks
      WHERE tenant_id=$1 AND staff_id = ANY($2::int[]) AND during && tstzrange($3,$4)`, [tenantId, staffIds, dayStart, dayEnd]);
  const abs = await q.many(
    `SELECT staff_id, starts_at AS s, ends_at AS e FROM absences
      WHERE tenant_id=$1 AND (staff_id IS NULL OR staff_id = ANY($2::int[])) AND starts_at < $4 AND ends_at > $3`, [tenantId, staffIds, dayStart, dayEnd]);
  const per = new Map(staffIds.map(id => [id, []]));
  for (const b of blocks) per.get(b.staff_id).push([+new Date(b.s), +new Date(b.e), 'busy']);
  for (const a of abs) {
    if (a.staff_id === null) for (const id of staffIds) per.get(id).push([+new Date(a.s), +new Date(a.e), 'absence']);
    else per.get(a.staff_id).push([+new Date(a.s), +new Date(a.e), 'absence']);
  }
  return per;
}

/**
 * Calcola gli orari disponibili per data/servizi/operatore.
 * @returns {Promise<{slots:Array<{time:string, staff_ids:number[]}>, plan:object, staff:Array}>}
 */
async function availability(tenant, { date, serviceIds, staffId = null, publicMode = true }, q = db) {
  U.date(date, { required: true });
  const st = tenant.settings.booking;
  const services = await loadServices(q, tenant.id, serviceIds, { onlineOnly: publicMode });
  const plan = buildPlan(services);
  let staff = await staffCandidates(q, tenant.id, services, staffId ? U.int(staffId, { min: 1 }) : null, { publicMode });
  if (publicMode) staff = staff.filter(s => s.online_bookable);
  const result = { slots: [], plan: { total_min: plan.total, price_cents: plan.price }, staff: staff.map(s => ({ id: s.id, name: s.name })) };
  if (!staff.length) return result;

  const today = U.todayLocal();
  if (publicMode) {
    if (date < today) return result;
    if (date > U.addDays(today, st.max_advance_days)) return result;
  }
  const dayStart = U.localToUtc(date, '00:00');
  const dayEnd = U.localToUtc(U.addDays(date, 1), '00:00');
  const busy = await busyForDay(q, tenant.id, staff.map(s => s.id), dayStart, dayEnd);
  const processing=await require('./processing-windows').existing(q,tenant.id,staff.map(s=>s.id),dayStart,dayEnd);
  const minStart = Date.now() + (publicMode ? st.min_notice_min : 0) * 60000;
  const step = Math.max(5, st.slot_step_min || 15);
  const slotMap = new Map();
  const load = new Map();

  for (const s of staff) {
    const b = busy.get(s.id);
    load.set(s.id, b.filter(x => x[2] === 'busy').reduce((a, x) => a + (x[1] - x[0]), 0));
    for (const [ws, we] of workingWindows(tenant, s, date)) {
      for (let m = Math.ceil(ws / step) * step; m + plan.total <= we; m += step) {
        const startAbs = +U.localToUtc(date, U.minToHHMM(m));
        if (startAbs < minStart) continue;
        const endPresence = startAbs + plan.total * 60000;
        if(!require('./processing-windows').fits(startAbs,endPresence,processing.filter(w=>w.staff_id===s.id)))continue;
        let ok = true;
        for (const [bs, be, kind] of b) {
          if (kind === 'absence') { if (bs < endPresence && be > startAbs) { ok = false; break; } continue; }
          for (const [rs, re] of plan.blocks) {
            const a1 = startAbs + rs * 60000, a2 = startAbs + re * 60000;
            if (bs < a2 && be > a1) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (!ok) continue;
        const key = U.minToHHMM(m);
        if (!slotMap.has(key)) slotMap.set(key, []);
        slotMap.get(key).push(s.id);
      }
    }
  }
  const order = new Map(staff.map((s, i) => [s.id, i]));
  result.slots = [...slotMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([time, ids]) => ({ time, staff_ids: ids.sort((x, y) => (load.get(x) - load.get(y)) || (order.get(x) - order.get(y))) }));
  const amounts=staff.map(person=>services.reduce((sum,service)=>sum+(require('./service-pricing').price(service,person.id)||0),0));
  if(amounts.length)result.plan.price_cents=Math.min(...amounts);
  return result;
}

// Dati occupazione per un operatore in un intervallo assoluto
function absoluteBlocks(plan, start) {
  return plan.blocks.map(([a, b]) => [new Date(+start + a * 60000), new Date(+start + b * 60000)]);
}

async function lockStaff(c, staffId) {
  await c.query('SELECT pg_advisory_xact_lock($1, $2)', [7301, staffId]);
}

async function assertFree(c, tenantId, staffId, blocks, excludeAppointmentId = null) {
  for (const [s, e] of blocks) {
    const hit = await c.one(
      `SELECT appointment_id FROM busy_blocks WHERE tenant_id=$1 AND staff_id=$2 AND during && tstzrange($3,$4)
         AND ($5::int IS NULL OR appointment_id <> $5) LIMIT 1`, [tenantId, staffId, s, e, excludeAppointmentId]);
    if (hit) throw conflict('L’orario selezionato non è più disponibile', { appointment_id: hit.appointment_id });
  }
}
async function assertNoAbsence(c, tenantId, staffId, start, end) {
  const a = await c.one(`SELECT kind, reason FROM absences WHERE tenant_id=$1 AND (staff_id IS NULL OR staff_id=$2) AND starts_at < $4 AND ends_at > $3 LIMIT 1`,
    [tenantId, staffId, start, end]);
  if (a) throw conflict(`Operatore non disponibile (${a.kind}${a.reason ? ': ' + a.reason : ''})`);
}

// Inserisce un blocco di occupazione. Con `lenient` (solo gestionale) un doppione non è un errore:
// se il database ha ancora il vecchio vincolo di esclusione, il blocco già presente dell'altro
// appuntamento continua a segnare l'orario come occupato per le prenotazioni online.
async function insertBlock(c, tenantId, apptId, staffId, s, e, lenient = false) {
  const sql = `INSERT INTO busy_blocks(tenant_id, appointment_id, staff_id, during) VALUES ($1,$2,$3,tstzrange($4,$5))`;
  if (!lenient) return c.query(sql, [tenantId, apptId, staffId, s, e]);
  await c.query('SAVEPOINT busy_block');
  try {
    await c.query(sql, [tenantId, apptId, staffId, s, e]);
    await c.query('RELEASE SAVEPOINT busy_block');
  } catch (err) {
    await c.query('ROLLBACK TO SAVEPOINT busy_block');
    await c.query('RELEASE SAVEPOINT busy_block');
    if (!err || err.code !== '23P01') throw err;
  }
}
async function insertBlocks(c, tenantId, apptId, staffId, blocks, { lenient = false } = {}) {
  await c.query('DELETE FROM busy_blocks WHERE appointment_id=$1', [apptId]);
  for (const [s, e] of blocks) await insertBlock(c, tenantId, apptId, staffId, s, e, lenient);
}

function mapExclusion(e) {
  if (e && e.code === '23P01') return conflict('L’orario selezionato non è più disponibile');
  return e;
}

async function upsertCustomer(c, tenantId, { first_name, last_name, phone, email, consent_privacy, consent_marketing, audience,notes }) {
  const pn = U.normPhone(phone);
  let cust = null;
  if (pn) cust = await c.one('SELECT * FROM customers WHERE tenant_id=$1 AND phone_norm=$2 AND NOT anonymized ORDER BY id LIMIT 1', [tenantId, pn]);
  if (!cust && email) cust = await c.one('SELECT * FROM customers WHERE tenant_id=$1 AND lower(email)=lower($2) AND NOT anonymized ORDER BY id LIMIT 1', [tenantId, email]);
  if (cust) {
    cust = await c.one(
      `UPDATE customers SET email=COALESCE(email,$2), phone=COALESCE(phone,$3), phone_norm=COALESCE(phone_norm,$4),
              last_name=COALESCE(last_name,$5),
              consent_privacy = consent_privacy OR $6, consent_marketing = CASE WHEN $7::boolean IS NULL THEN consent_marketing ELSE $7 END,
              consent_updated_at = now(), audience=COALESCE(audience,$8)
        WHERE id=$1 RETURNING *`, [cust.id, email, phone, pn, last_name, !!consent_privacy, consent_marketing === undefined ? null : !!consent_marketing, audience || null]);
    return cust;
  }
  return c.one(
    `INSERT INTO customers(tenant_id, first_name, last_name, phone, phone_norm, email, consent_privacy, consent_marketing, consent_updated_at, audience,notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9,$10) RETURNING *`,
    [tenantId, first_name, last_name, phone, pn, email, !!consent_privacy, !!consent_marketing, audience || null,notes||null]);
}

/**
 * Crea un appuntamento in modo atomico.
 * opts: { tenant, date, time, serviceIds, staffId|null, customer:{...}|customerId, source, notes, internalNotes, status, userId, publicMode }
 */
async function createAppointment(opts) {
  const { tenant } = opts;
  U.date(opts.date, { required: true });
  if (!U.TIME_RE.test(opts.time || '')) throw bad('Orario non valido');
  if(opts.serviceRows)return require('./appointment-layout').create(opts);
  const create = async c => {
    let services = await loadServices(c, tenant.id, opts.serviceIds, { onlineOnly: opts.publicMode });
    if(opts.publicMode&&!opts.staffId&&require('./service-pricing').needsChoice(services))throw bad('Scegli l’operatore per conoscere il prezzo esatto dei servizi');
    if(opts.serviceSnapshots)services=services.map((s,i)=>({...s,...opts.serviceSnapshots[i],id:s.id}));
    const plan = buildPlan(services);
    const start = U.localToUtc(opts.date, opts.time);
    const end = new Date(+start + plan.total * 60000);

    let candidates;
    if (opts.publicMode) {
      const av = await availability(tenant, { date: opts.date, serviceIds: opts.serviceIds, staffId: opts.staffId, publicMode: true }, c);
      const slot = av.slots.find(s => s.time === opts.time);
      if (!slot) throw conflict('L’orario selezionato non è più disponibile. Scegli un altro orario.');
      candidates = slot.staff_ids;
    } else {
      if (!opts.staffId) throw bad('Seleziona l’operatore');
      candidates = [U.int(opts.staffId, { min: 1 })];
      const valid=await staffCandidates(c,tenant.id,services,candidates[0],{publicMode:opts.publicMode});
      if(!valid.length)throw bad('Operatore non attivo o non abilitato ai servizi selezionati');
    }

    let customerId = opts.customerId || null;
    if (!customerId && opts.customer) customerId = (await upsertCustomer(c, tenant.id, opts.customer)).id;
    if (customerId) {
      const ok = await c.one('SELECT id FROM customers WHERE tenant_id=$1 AND id=$2', [tenant.id, customerId]);
      if (!ok) throw bad('Cliente non valido');
    }

    const blocks = absoluteBlocks(plan, start);
    let lastErr;
    for (const staffId of candidates) {
      try {
        await c.query('SAVEPOINT try_staff');
        await lockStaff(c, staffId);
        const priced=opts.serviceSnapshots?services:await require('./service-pricing').resolve(c,tenant.id,services,staffId);
        if (opts.publicMode) await require('./processing-windows').assertFit(c,tenant.id,staffId,start,end);
        if (!opts.forceOutsideHours) {
          const staff = await c.one('SELECT * FROM staff WHERE tenant_id=$1 AND id=$2 AND active', [tenant.id, staffId]);
          assertWithinWorkingHours(tenant, staff, start, end);
        }
        if (opts.publicMode) await assertFree(c, tenant.id, staffId, blocks);
        await assertNoAbsence(c, tenant.id, staffId, start, end);
        const status = opts.status || (opts.publicMode && tenant.settings.booking.require_approval ? 'in_attesa' : 'confermato');
        const marks = initialReminderMarks(tenant, start);
        const appt = await c.one(
          `INSERT INTO appointments(tenant_id, customer_id, staff_id, starts_at, ends_at, status, source, customer_notes, internal_notes,
                                    total_cents, manage_token, created_by, recurrence_group, reminder_sent_at, reminder_2h_sent_at, requested_staff)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
          [tenant.id, customerId, staffId, start, end, status, opts.publicMode ? 'online' : 'staff',
            opts.notes || null, opts.internalNotes || null, priced.reduce((sum,s)=>sum+s.price_cents,0), U.token(18), opts.userId || null, opts.recurrenceGroup || null,
            marks.reminderSentAt, marks.reminder2hSentAt, Boolean(opts.requestedStaff)]);
        let i = 0;
        for (const it of plan.items) {
          await c.query(`INSERT INTO appointment_services(tenant_id, appointment_id, service_id, name, price_cents, starts_at, ends_at, sort,
                          staff_id, processing_start_snapshot, processing_snapshot, buffer_snapshot, requested_staff)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [tenant.id, appt.id, it.service.id, it.service.name, priced[i].price_cents,
              new Date(+start + it.start * 60000), new Date(+start + it.end * 60000), i++, staffId,
              it.service.processing_start_min || 0, it.service.processing_min || 0, it.service.buffer_min || 0, Boolean(opts.requestedStaff)]);
        }
        await insertBlocks(c, tenant.id, appt.id, staffId, blocks, { lenient: !opts.publicMode });
        await c.query('RELEASE SAVEPOINT try_staff');
        return appt;
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT try_staff');
        lastErr = mapExclusion(e);
        if (lastErr.status !== 409) throw lastErr;
      }
    }
    throw lastErr || conflict('L’orario selezionato non è più disponibile');
  };
  return opts.client ? create(opts.client) : db.tx(create);
}

function initialReminderMarks(tenant, start) {
  const leadMs = start.getTime() - Date.now();
  const firstHours = Math.max(3, Number(tenant?.settings?.notifications?.reminder_hours) || 24);
  const now = new Date();
  return {
    reminderSentAt: leadMs <= firstHours * 3600000 ? now : null,
    reminder2hSentAt: leadMs <= 2 * 3600000 ? now : null,
  };
}

/** Sposta/modifica un appuntamento con controllo di versione (nessuna sovrascrittura silenziosa) */
async function rescheduleAppointment(tenant, id, { date, time, staffId, durationMin, version, forceOutsideHours = false, publicMode = false, actor,fields={} }) {
  return db.tx(async c => {
    const appt = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenant.id, id]);
    if (!appt) throw bad('Appuntamento non trovato');
    if(actor)policy.assertScope(actor,appt,true);
    if (version !== undefined && version !== null && +version !== appt.version)
      throw conflict('L’appuntamento è stato modificato da un altro utente. Ricarica l’agenda.', { current_version: appt.version });
    if (['cancellato', 'completato', 'assente'].includes(appt.status)) throw bad('Appuntamento non modificabile in questo stato');
    if(fields.customerId && !await c.one('SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2',[tenant.id,fields.customerId]))throw bad('Cliente non valido');

    const items = await snapshotItems(c, tenant.id, id);
    if(require('./appointment-layout').complex(items,appt))return require('./appointment-layout').reschedule(c,tenant,appt,items,{date,time,staffId,durationMin,forceOutsideHours,publicMode,actor,fields});
    const services = items.map(it => ({
      id: it.service_id, name: it.name, price_cents: it.price_cents,
      duration_min: Math.round((new Date(it.ends_at) - new Date(it.starts_at)) / 60000),
      processing_start_min: it.processing_start_min || 0, processing_min: it.processing_min || 0, buffer_min: it.buffer_min || 0,
    }));
    if (durationMin) {
      // modifica rapida durata: si applica all'ultimo servizio
      const diff = U.int(durationMin, { min: 5, max: 720, name: 'Durata' }) - services.reduce((a, s) => a + s.duration_min, 0);
      const last = services[services.length - 1];
      const next = last.duration_min + diff;
      if (next < 5) throw bad('La durata totale non può essere inferiore ai servizi precedenti più 5 minuti');
      if (last.processing_start_min + last.processing_min > next) throw bad('La nuova durata non copre i tempi di posa del servizio');
      last.duration_min = next;
    }
    const plan = buildPlan(services);
    const newStaff = staffId ? U.int(staffId, { min: 1 }) : appt.staff_id;
    const st = await c.one('SELECT * FROM staff WHERE tenant_id=$1 AND id=$2', [tenant.id, newStaff]);
    if (!st) throw bad('Operatore non valido');
    if(!(await staffCandidates(c,tenant.id,services,newStaff)).length)throw bad('Operatore non attivo o non abilitato a questi servizi');
    const start = date && time ? U.localToUtc(U.date(date), time) : new Date(appt.starts_at);
    if (time && !U.TIME_RE.test(time)) throw bad('Orario non valido');
    const end = new Date(+start + plan.total * 60000);
    if (!forceOutsideHours) assertWithinWorkingHours(tenant, st, start, end);
    if (publicMode) {
      const p = U.localParts(start);
      const av = await availabilityExcluding(tenant, c, { date: p.date, services, staff: st, excludeId: id });
      if (!av.includes(p.time)) throw conflict('L’orario selezionato non è disponibile');
    }
    await lockStaff(c, newStaff);
    if (publicMode) await require('./processing-windows').assertFit(c,tenant.id,newStaff,start,end,id);
    const blocks = absoluteBlocks(plan, start);
    if (publicMode) await assertFree(c, tenant.id, newStaff, blocks, id);
    await assertNoAbsence(c, tenant.id, newStaff, start, end);
    try {
      await insertBlocks(c, tenant.id, id, newStaff, blocks, { lenient: !publicMode });
    } catch (e) { throw mapExclusion(e); }
    let o = 0, i = 0;
    for (const it of items) {
      const d = services[i].duration_min;
      await c.query('UPDATE appointment_services SET starts_at=$2, ends_at=$3, staff_id=$4,processing_start_snapshot=$5,processing_snapshot=$6,buffer_snapshot=$7 WHERE id=$1',
        [it.id, new Date(+start + o * 60000), new Date(+start + (o + d) * 60000), newStaff,services[i].processing_start_min,services[i].processing_min,services[i].buffer_min]);
      o += d; i++;
    }
    const marks = initialReminderMarks(tenant, start);
    return c.one(`UPDATE appointments SET starts_at=$2, ends_at=$3, staff_id=$4, version=version+1, updated_at=now(), reminder_sent_at=$8, reminder_2h_sent_at=$9,
      customer_notes=COALESCE($5,customer_notes),internal_notes=COALESCE($6,internal_notes),customer_id=COALESCE($7,customer_id)
                   WHERE id=$1 RETURNING *`, [id, start, end, newStaff,fields.notes??null,fields.internalNotes??null,fields.customerId||null,marks.reminderSentAt,marks.reminder2hSentAt]);
  });
}

// Disponibilità per riprogrammazione pubblica: considera i blocchi dell'appuntamento stesso come liberi
async function availabilityExcluding(tenant, c, { date, services, staff, excludeId }) {
  const plan = buildPlan(services);
  const st = tenant.settings.booking;
  const dayStart = U.localToUtc(date, '00:00');
  const dayEnd = U.localToUtc(U.addDays(date, 1), '00:00');
  const busy = (await busyForDay(c, tenant.id, [staff.id], dayStart, dayEnd)).get(staff.id);
  const processing=await require('./processing-windows').existing(c,tenant.id,[staff.id],dayStart,dayEnd,excludeId);
  const own = await c.many(`SELECT lower(during) s, upper(during) e FROM busy_blocks WHERE appointment_id=$1`, [excludeId]);
  const ownSet = new Set(own.map(o => +new Date(o.s) + ':' + +new Date(o.e)));
  const b = busy.filter(x => !(x[2] === 'busy' && ownSet.has(x[0] + ':' + x[1])));
  const out = [];
  const minStart = Date.now() + st.min_notice_min * 60000;
  const step = Math.max(5, st.slot_step_min || 15);
  for (const [ws, we] of workingWindows(tenant, staff, date)) {
    for (let m = Math.ceil(ws / step) * step; m + plan.total <= we; m += step) {
      const sAbs = +U.localToUtc(date, U.minToHHMM(m));
      if (sAbs < minStart) continue;
      const endP = sAbs + plan.total * 60000;
      if(!require('./processing-windows').fits(sAbs,endP,processing))continue;
      const clash = b.some(([bs, be, kind]) => kind === 'absence' ? (bs < endP && be > sAbs)
        : plan.blocks.some(([rs, re]) => bs < sAbs + re * 60000 && be > sAbs + rs * 60000));
      if (!clash) out.push(U.minToHHMM(m));
    }
  }
  return out;
}

async function setStatus(tenant, id, status, { version, reason,actor } = {}) {
  U.oneOf(status, ['in_attesa', 'confermato', 'arrivato', 'in_lavorazione', 'completato', 'cancellato', 'assente'], 'Stato');
  return db.tx(async c => {
    const appt = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenant.id, id]);
    if (!appt) throw bad('Appuntamento non trovato');
    if(actor)policy.assertScope(actor,appt,true);
    if(actor)await require('./appointment-layout').authorize(c,tenant,appt,actor);
    if (version !== undefined && version !== null && +version !== appt.version)
      throw conflict('L’appuntamento è stato modificato da un altro utente. Ricarica l’agenda.');
    policy.assertTransition(appt, status);
    if(status==='cancellato' && await c.one(`SELECT 1 FROM sales WHERE tenant_id=$1 AND appointment_id=$2 AND status='chiusa' AND fully_refunded_at IS NULL`,[tenant.id,id]))
      throw conflict('Prima di annullare occorre rettificare l’incasso con un rimborso.');
    if (status === 'cancellato' || status === 'assente') await c.query('DELETE FROM busy_blocks WHERE appointment_id=$1', [id]);
    return c.one(`UPDATE appointments SET status=$2, version=version+1, updated_at=now(),
                    cancelled_at = CASE WHEN $2='cancellato' THEN now() ELSE NULL END,
                    cancel_reason = CASE WHEN $2='cancellato' THEN $3 ELSE NULL END
                  WHERE id=$1 RETURNING *`, [id, status, reason || null]);
  });
}

// Snapshot nullable: i vecchi record non vengono convertiti né riscritti.
async function snapshotItems(c, tenantId, id) {
  return c.many(`SELECT a.*, COALESCE(a.processing_start_snapshot,phase.processing_start_min,s.processing_start_min,0) processing_start_min,
      COALESCE(a.processing_snapshot,phase.processing_min,s.processing_min,0) processing_min, COALESCE(a.buffer_snapshot,phase.buffer_min,s.buffer_min,0) buffer_min
      FROM appointment_services a LEFT JOIN services s ON s.id=a.service_id AND s.tenant_id=a.tenant_id
      LEFT JOIN appointment_service_timings phase ON phase.tenant_id=a.tenant_id AND phase.appointment_service_id=a.id
      WHERE a.tenant_id=$1 AND a.appointment_id=$2 ORDER BY a.sort,a.id`, [tenantId, id]);
}
async function restoreOccupancy(c, tenant, appt) {
  const items = await snapshotItems(c, tenant.id, appt.id);
  if(require('./appointment-layout').complex(items,appt))return require('./appointment-layout').occupy(c,tenant,appt,items);
  const plan = buildPlan(items.map(it => ({ ...it, duration_min: Math.round((new Date(it.ends_at) - new Date(it.starts_at)) / 60000) })));
  await lockStaff(c, appt.staff_id);
  const blocks = absoluteBlocks(plan, new Date(appt.starts_at));
  await assertNoAbsence(c, tenant.id, appt.staff_id, appt.starts_at, appt.ends_at);
  await insertBlocks(c, tenant.id, appt.id, appt.staff_id, blocks, { lenient: true });
}
async function addService(tenant, id, serviceId, version, actor, { staffId = null } = {}) {
  return db.tx(async c => {
    const a = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenant.id, id]);
    if (!a) throw bad('Appuntamento non trovato');
    if (actor) policy.assertScope(actor, a, true);
    if (actor) await require('./appointment-layout').authorize(c, tenant, a, actor);
    policy.assertMutable(a);
    if (+version !== a.version) throw conflict('Appuntamento modificato: ricarica la scheda.');
    const sale = await c.one(`SELECT id FROM sales WHERE tenant_id=$1 AND appointment_id=$2 AND status<>'annullata' AND fully_refunded_at IS NULL`, [tenant.id, id]);
    if (sale) throw conflict('Annulla prima il conto aperto: il carrello deve rimanere coerente con i servizi.');
    const services = await loadServices(c, tenant.id, [serviceId]);
    let targetStaff = staffId ? U.int(staffId, { min: 1, name: 'Operatore' }) : a.staff_id;
    if (actor && policy.ownCalendar(actor) && targetStaff !== actor.staff_id) throw require('./http').forbidden();
    if (!(await staffCandidates(c, tenant.id, services, targetStaff)).length) {
      if (!staffId && !(actor && policy.ownCalendar(actor))) {
        const eligible = await staffCandidates(c, tenant.id, services, null);
        if (eligible.length) targetStaff = eligible[0].id;
        else throw bad('Nessun operatore abilitato a questo servizio');
      } else {
        throw bad('Operatore non abilitato a questo servizio');
      }
    }
    const items = await snapshotItems(c, tenant.id, id);
    if (items.length >= 8) throw bad('Massimo 8 servizi per appuntamento');
    const s = (await require('./service-pricing').resolve(c, tenant.id, services, targetStaff))[0];
    const start = new Date(a.ends_at), end = new Date(+start + s.duration_min * 60000);
    await lockStaff(c, targetStaff);
    await c.query(`INSERT INTO appointment_services(tenant_id,appointment_id,service_id,name,price_cents,starts_at,ends_at,sort,staff_id,
      processing_start_snapshot,processing_snapshot,buffer_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [tenant.id, id, s.id, s.name, s.price_cents, start, end, items.length, targetStaff, s.processing_start_min || 0, s.processing_min || 0, s.buffer_min || 0]);
    const updated = await c.one('UPDATE appointments SET ends_at=$3,total_cents=total_cents+$4,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *', [tenant.id, id, end, s.price_cents]);
    await restoreOccupancy(c, tenant, updated);
    return updated;
  });
}

async function updateServiceItem(tenant, id, itemId, { durationMin, staffId, time, version, forceOutsideHours = false, actor } = {}) {
  return db.tx(async c => {
    const a = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenant.id, id]);
    if (!a) throw bad('Appuntamento non trovato');
    const items = await snapshotItems(c, tenant.id, id);
    if (actor) await require('./appointment-layout').authorize(c, tenant, a, actor, items);
    policy.assertMutable(a);
    if (version !== undefined && version !== null && +version !== a.version) throw conflict('Appuntamento modificato: ricarica la scheda.');
    const target = items.find(x => x.id === itemId);
    if (!target) throw bad('Servizio non trovato nell’appuntamento');
    const nextStaff = staffId !== undefined && staffId !== null ? U.int(staffId, { min: 1, name: 'Operatore' }) : (target.staff_id || a.staff_id);
    if (actor && policy.ownCalendar(actor) && nextStaff !== actor.staff_id) throw require('./http').forbidden();
    const curDur = Math.round((new Date(target.ends_at) - new Date(target.starts_at)) / 60000);
    const nextDur = durationMin !== undefined && durationMin !== null ? U.int(durationMin, { min: 5, max: 720, name: 'Durata' }) : curDur;
    if (nextDur % 5 !== 0) throw bad('Durata servizio: a passi di cinque minuti');
    if (target.service_id && !(await staffCandidates(c, tenant.id, [{ id: target.service_id }], nextStaff)).length) {
      throw bad('Operatore non attivo o non abilitato a questo servizio');
    }
    if (time !== undefined && time !== null && time !== '') {
      // Spostamento del singolo servizio nella stessa giornata dell'appuntamento.
      if (!U.TIME_RE.test(time)) throw bad('Orario non valido');
      const minute = U.toMin(time);
      if (minute % 5 !== 0) throw bad('L’orario deve rispettare intervalli di 5 minuti');
      if (minute + nextDur > 1440) throw bad('Il servizio deve terminare nella stessa giornata');
      target.starts_at = U.localToUtc(U.localParts(new Date(target.starts_at)).date, time);
    }
    target.staff_id = nextStaff;
    target.ends_at = new Date(+new Date(target.starts_at) + nextDur * 60000);
    if ((target.processing_start_min || 0) + (target.processing_min || 0) > nextDur) {
      if (target.processing_min > 0 && nextDur >= target.processing_min) {
        target.processing_start_min = Math.max(0, nextDur - target.processing_min);
      } else {
        target.processing_start_min = 0;
        target.processing_min = 0;
      }
    }
    if (!forceOutsideHours) {
      const staff = await c.one('SELECT * FROM staff WHERE tenant_id=$1 AND id=$2 AND active', [tenant.id, nextStaff]);
      if (!staff) throw bad('Operatore non attivo');
      assertWithinWorkingHours(tenant, staff, target.starts_at, target.ends_at);
    }
    await require('./appointment-layout').occupy(c, tenant, a, items, { checkProcessing: true });
    await c.query(
      `UPDATE appointment_services
          SET ends_at=$3, staff_id=$4, processing_start_snapshot=$5, processing_snapshot=$6, starts_at=$7
        WHERE tenant_id=$1 AND id=$2`,
      [tenant.id, target.id, target.ends_at, target.staff_id, target.processing_start_min || 0, target.processing_min || 0, target.starts_at]
    );
    // L'ordine delle righe segue sempre l'orario: la prima riga è quella che inizia prima.
    items.sort((x, y) => +new Date(x.starts_at) - +new Date(y.starts_at) || x.sort - y.sort || x.id - y.id);
    for (const [sort, it] of items.entries()) if (it.sort !== sort) await c.query('UPDATE appointment_services SET sort=$3 WHERE tenant_id=$1 AND id=$2', [tenant.id, it.id, sort]);
    const minStart = new Date(Math.min(...items.map(x => +new Date(x.starts_at))));
    const maxEnd = new Date(Math.max(...items.map(x => +new Date(x.ends_at))));
    const mainStaff = items[0].staff_id || a.staff_id;
    return c.one(
      `UPDATE appointments SET starts_at=$3, ends_at=$4, staff_id=$5, version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenant.id, a.id, minStart, maxEnd, mainStaff]
    );
  });
}
async function cancelSeries(tenant, id, { version, staffId = null, reason } = {}) {
  return db.tx(async c => {
    // Ordine stabile anche per due richieste concorrenti sulla stessa serie.
    const anchor = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2',[tenant.id,id]);
    if (!anchor) throw bad('Appuntamento non trovato');
    const rows = await c.many(`SELECT * FROM appointments WHERE tenant_id=$1 AND
      (id=$2 OR ($3::text IS NOT NULL AND recurrence_group=$3 AND starts_at >= $4)) ORDER BY id FOR UPDATE`,
      [tenant.id,id,anchor.recurrence_group,anchor.starts_at]);
    const a = rows.find(r=>r.id===id);
    if (+version !== a.version) throw conflict('Appuntamento modificato: ricarica la scheda.');
    for (const row of rows) {
      if (row.status === 'cancellato') continue;
      policy.assertMutable(row);
      if (staffId && row.staff_id !== staffId) throw conflict('La serie include appuntamenti di altri operatori: annullamento non eseguito.');
      if(staffId&&await c.one('SELECT 1 FROM appointment_services WHERE tenant_id=$1 AND appointment_id=$2 AND staff_id<>$3 LIMIT 1',[tenant.id,row.id,staffId]))throw conflict('La serie include servizi di altri operatori: annullamento non eseguito.');
      const paid = await c.one(`SELECT 1 FROM sales WHERE tenant_id=$1 AND appointment_id=$2 AND status='chiusa' AND fully_refunded_at IS NULL`,[tenant.id,row.id]);
      if (paid) throw conflict('La serie include un incasso: occorre prima una rettifica finanziaria.');
    }
    const ids=rows.filter(r=>r.status!=='cancellato').map(r=>r.id);
    await c.query('DELETE FROM busy_blocks WHERE tenant_id=$1 AND appointment_id=ANY($2::int[])',[tenant.id,ids]);
    return c.many(`UPDATE appointments SET status='cancellato',cancelled_at=now(),cancel_reason=$3,version=version+1,updated_at=now()
      WHERE tenant_id=$1 AND id=ANY($2::int[]) RETURNING *`,[tenant.id,ids,reason||null]);
  });
}
async function splitServiceItem(tenant, id, itemId, version, actor) {
  return db.tx(async c => {
    const a = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenant.id, id]);
    if (!a) throw bad('Appuntamento non trovato');
    const items = await snapshotItems(c, tenant.id, id);
    if (actor) await require('./appointment-layout').authorize(c, tenant, a, actor, items);
    policy.assertMutable(a);
    if (version !== undefined && version !== null && +version !== a.version) throw conflict('Appuntamento modificato: ricarica la scheda.');
    const sale = await c.one(`SELECT id FROM sales WHERE tenant_id=$1 AND appointment_id=$2 AND status<>'annullata' AND fully_refunded_at IS NULL`, [tenant.id, id]);
    if (sale) throw conflict('Annulla prima il conto aperto prima di dividere l’appuntamento.');
    if (items.length < 2) throw bad('Per dividere l’appuntamento devono esserci almeno due servizi');
    const target = items.find(x => x.id === itemId);
    if (!target) throw bad('Servizio non trovato nell’appuntamento');
    const remaining = items.filter(x => x.id !== itemId);
    const marks = initialReminderMarks(tenant, new Date(target.starts_at));
    const created = await c.one(
      `INSERT INTO appointments(tenant_id,location_id,customer_id,staff_id,starts_at,ends_at,status,source,customer_notes,internal_notes,total_cents,manage_token,created_by,recurrence_group,reminder_sent_at,reminder_2h_sent_at,order_code,booking_code,fee_percent)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [tenant.id, a.location_id, a.customer_id, target.staff_id || a.staff_id, target.starts_at, target.ends_at, a.status, a.source,
        a.customer_notes, a.internal_notes, target.price_cents, U.token(18), a.created_by, null, marks.reminderSentAt, marks.reminder2hSentAt,
        a.order_code || null, a.booking_code || null, a.fee_percent ?? null]
    );
    await c.query('UPDATE appointment_services SET appointment_id=$3, sort=0 WHERE tenant_id=$1 AND id=$2', [tenant.id, target.id, created.id]);
    const remStart = new Date(Math.min(...remaining.map(x => +new Date(x.starts_at))));
    const remEnd = new Date(Math.max(...remaining.map(x => +new Date(x.ends_at))));
    const remTotal = remaining.reduce((sum, x) => sum + (x.price_cents || 0), 0);
    const updated = await c.one(
      `UPDATE appointments SET starts_at=$3, ends_at=$4, staff_id=$5, total_cents=$6, version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenant.id, a.id, remStart, remEnd, remaining[0].staff_id || a.staff_id, remTotal]
    );
    await c.query('DELETE FROM busy_blocks WHERE tenant_id=$1 AND appointment_id=$2', [tenant.id, a.id]);
    await require('./appointment-layout').occupy(c, tenant, updated, remaining);
    await require('./appointment-layout').occupy(c, tenant, created, [target]);
    return { original: updated, created };
  });
}

module.exports = { availability, createAppointment, rescheduleAppointment, setStatus, buildPlan, upsertCustomer, salonWindowsForDate, workingWindows, isWithinWorkingHours, assertWithinWorkingHours, availabilityExcluding, loadServices,
  snapshotItems, restoreOccupancy, insertBlock, addService, updateServiceItem, splitServiceItem, cancelSeries,lockStaff,assertFree,assertNoAbsence,mapExclusion,staffCandidates,initialReminderMarks };
