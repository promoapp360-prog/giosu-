'use strict';
const {customerSearch}=require('../lib/customer-search');
const crypto = require('crypto');
const db = require('../lib/db');
const H = require('../lib/http');
const U = require('../lib/util');
const auth = require('../lib/auth');
const booking = require('../lib/booking');
const hooks = require('../lib/hooks');
const notifications = require('../lib/notifications');
const { audit } = require('./admin-core');
const policy = require('../lib/appointment-policy');
const customerDedupe=require('../lib/customer-dedupe');

const APPT_SELECT = `
  SELECT a.*, c.first_name, c.last_name, c.phone, c.email, c.birth_date, c.is_blacklist, c.blacklist_reason, c.notes AS customer_profile_notes, c.preferences AS customer_profile_preferences,
         -- Cliente nuova: primo appuntamento in assoluto, e non presente tra i clienti importati dall'agenda precedente.
         (a.customer_id IS NOT NULL
           AND NOT EXISTS(SELECT 1 FROM customer_import_records ir WHERE ir.tenant_id=a.tenant_id AND ir.customer_id=a.customer_id)
           AND NOT EXISTS(SELECT 1 FROM appointments p WHERE p.tenant_id=a.tenant_id AND p.customer_id=a.customer_id AND p.id<>a.id
             AND p.starts_at<a.starts_at AND p.status NOT IN('cancellato','assente'))) AS is_new_customer,
         (SELECT l.created_at FROM audit_log l WHERE l.tenant_id=a.tenant_id AND l.action='customer_departure'
           AND l.entity='appointment' AND l.entity_id=a.id::text ORDER BY l.id LIMIT 1) AS customer_departed_at,
         s.name AS staff_name, s.color AS staff_color,
         ARRAY(SELECT DISTINCT COALESCE(x.staff_id,a.staff_id) FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id) assigned_staff_ids,
         COALESCE(u.display_name,u.username,CASE WHEN a.source='online' THEN 'Cliente online' ELSE 'Staff' END) booked_by,
         COALESCE((SELECT json_agg(json_build_object('id', x.id, 'service_id', x.service_id, 'name', x.name, 'price_cents', x.price_cents,
                    'starts_at', x.starts_at, 'ends_at', x.ends_at,'staff_id',COALESCE(x.staff_id,a.staff_id),
                    'processing_start_min',COALESCE(x.processing_start_snapshot,(SELECT p.processing_start_min FROM appointment_service_timings p WHERE p.appointment_service_id=x.id AND p.tenant_id=x.tenant_id),(SELECT p.processing_start_min FROM services p WHERE p.id=x.service_id AND p.tenant_id=x.tenant_id),0),
                    'processing_min',COALESCE(x.processing_snapshot,(SELECT p.processing_min FROM appointment_service_timings p WHERE p.appointment_service_id=x.id AND p.tenant_id=x.tenant_id),(SELECT p.processing_min FROM services p WHERE p.id=x.service_id AND p.tenant_id=x.tenant_id),0),
                    'buffer_min',COALESCE(x.buffer_snapshot,(SELECT p.buffer_min FROM appointment_service_timings p WHERE p.appointment_service_id=x.id AND p.tenant_id=x.tenant_id),(SELECT p.buffer_min FROM services p WHERE p.id=x.service_id AND p.tenant_id=x.tenant_id),0),
                    'color',(SELECT p.color FROM services p WHERE p.id=x.service_id AND p.tenant_id=x.tenant_id),
                    'short_name',(SELECT p.short_name FROM services p WHERE p.id=x.service_id AND p.tenant_id=x.tenant_id),
                    'requested_staff',COALESCE(x.requested_staff,a.requested_staff,false),
                    'staff_name',(SELECT z.name FROM staff z WHERE z.tenant_id=a.tenant_id AND z.id=COALESCE(x.staff_id,a.staff_id))) ORDER BY x.sort,x.id) FROM appointment_services x WHERE x.appointment_id=a.id AND x.tenant_id=a.tenant_id), '[]') AS services,
         (SELECT id FROM sales WHERE tenant_id=a.tenant_id AND appointment_id=a.id AND status<>'annullata' AND fully_refunded_at IS NULL ORDER BY id DESC LIMIT 1) AS sale_id,
         EXISTS(SELECT 1 FROM sales WHERE tenant_id=a.tenant_id AND appointment_id=a.id AND status='chiusa' AND fully_refunded_at IS NULL) AS is_paid,
         COALESCE((SELECT sum(total_cents-refunded_cents) FROM sales WHERE tenant_id=a.tenant_id AND appointment_id=a.id AND status='chiusa'),0)::int paid_cents,
         COALESCE((SELECT sum(refunded_cents) FROM sales WHERE tenant_id=a.tenant_id AND appointment_id=a.id AND status='chiusa'),0)::int refunded_cents,
         COALESCE((SELECT json_agg(json_build_object('id',z.id,'closed_at',z.closed_at,'created_at',z.created_at,'total_cents',z.total_cents,
            'refunded_cents',z.refunded_cents,'fully_refunded_at',z.fully_refunded_at,
            'service_count',(SELECT count(*) FROM sale_items i WHERE i.tenant_id=a.tenant_id AND i.sale_id=z.id AND i.kind='servizio')) ORDER BY z.id DESC)
            FROM sales z WHERE z.tenant_id=a.tenant_id AND z.appointment_id=a.id AND z.status='chiusa'),'[]') AS transactions
    FROM appointments a
    LEFT JOIN customers c ON c.id=a.customer_id
    JOIN staff s ON s.id=a.staff_id AND s.tenant_id=a.tenant_id
    LEFT JOIN users u ON u.id=a.created_by AND u.tenant_id=a.tenant_id`;

function canTouch(user, appt) {
  if (auth.can(user, 'agenda.edit')) return true;
  return auth.can(user, 'agenda.own') && user.staff_id && user.staff_id === appt.staff_id&&!appt.assigned_staff_ids?.some(id=>id!==user.staff_id);
}

async function loadAppt(t, id, user) {
  const a = await db.one(`${APPT_SELECT} WHERE a.tenant_id=$1 AND a.id=$2`, [t.id, id]);
  if (!a) throw H.notFound('Appuntamento non trovato');
  if (user) policy.assertScope(user,a);
  return a;
}
const scopedStaff = req => policy.ownCalendar(req.user) ? req.user.staff_id || -1 : null;
function present(req,a) {
  const result=policy.appointment(req.user,a);
  if(req.user.role==='receptionist' && result.transactions)
    result.transactions=result.transactions.filter(s=>U.localParts(new Date(s.closed_at||s.created_at)).date===U.todayLocal());
  return result;
}
function emailWarning(a, context = 'create') {
  if (a && a.customer_id && a.email) return null;
  if (context === 'create') return 'Appuntamento salvato senza email cliente: conferme, modifiche e promemoria non potranno essere inviati.';
  if (context === 'cancel') return 'Appuntamento annullato senza email cliente: l’avviso automatico non è stato inviato.';
  if (context === 'confirm') return 'Appuntamento confermato senza email cliente: l’avviso automatico non è stato inviato.';
  return 'Nessuna email cliente: l’avviso automatico di modifica non è stato inviato.';
}

module.exports = function (r) {
  r.get('/api/admin/agenda', async req => {
    auth.require(req.user, 'agenda.view');
    const t = req.tenant;
    const from = U.date(req.query.from, { required: true });
    const to = U.date(req.query.to || req.query.from, { required: true });
    if (to < from) throw H.bad('Intervallo non valido');
    const start = U.localToUtc(from, '00:00'), end = U.localToUtc(U.addDays(to, 1), '00:00');
    const includeCancelled = req.query.cancelled === '1';
    const scope=scopedStaff(req);
    const appts = await db.many(`${APPT_SELECT} WHERE a.tenant_id=$1 AND a.starts_at < $3 AND a.ends_at > $2 AND ($4::int IS NULL OR a.staff_id=$4 OR EXISTS(SELECT 1 FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$4)) ${includeCancelled ? '' : "AND a.status <> 'cancellato'"} ORDER BY a.starts_at`, [t.id, start, end,scope]);
    const absences = await db.many(`SELECT x.*, s.name AS staff_name,EXISTS(SELECT 1 FROM audit_log l WHERE l.tenant_id=x.tenant_id AND l.entity='absence' AND l.entity_id=x.id::text AND l.action='agenda_block_create') is_agenda_block FROM absences x LEFT JOIN staff s ON s.id=x.staff_id WHERE x.tenant_id=$1 AND x.starts_at < $3 AND x.ends_at > $2 AND ($4::int IS NULL OR x.staff_id IS NULL OR x.staff_id=$4)`, [t.id, start, end,scope]);
    const staff = await db.many(`SELECT id, location_id, name, color, schedule, active, online_bookable, photo_url FROM staff WHERE tenant_id=$1 AND active AND ($2::int IS NULL OR id=$2) ORDER BY sort, id`, [t.id,scope]);
    const busy=await db.many('SELECT staff_id,lower(during) starts_at,upper(during) ends_at FROM busy_blocks WHERE tenant_id=$1 AND during&&tstzrange($2,$3) AND ($4::int IS NULL OR staff_id=$4)',[t.id,start,end,scope]);
    const processing_windows=require('../lib/processing-windows').windows(appts,busy,absences).filter(w=>!scope||w.staff_id===scope);
    return { appointments: appts.map(a=>present(req,a)), absences:absences.map(a=>policy.ownCalendar(req.user)?{...a,reason:null}:a), staff, hours: t.settings.hours, special_openings: t.settings.special_openings || [], step: t.settings.booking.slot_step_min,processing_windows };
  });

  r.get('/api/admin/appointments/search', async req => {
    auth.require(req.user, 'agenda.view');
    if(req.user.role==='base') throw H.forbidden();
    const q = U.str(req.query.q, { required: true, max: 80, name: 'Ricerca' });
    const params=[req.tenant.id,scopedStaff(req)];
    const searchWhere=customerSearch(q,params,{email:false});
    const rows=await db.many(`${APPT_SELECT} WHERE a.tenant_id=$1 AND ($2::int IS NULL OR a.staff_id=$2 OR EXISTS(SELECT 1 FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$2)) AND (${searchWhere})
                    ORDER BY a.starts_at DESC LIMIT 50`, params);
    return rows.map(a=>present(req,a));
  });

  r.get('/api/admin/appointments/:id', async req => {
    auth.require(req.user, 'agenda.view');
    const a = await loadAppt(req.tenant, U.int(req.params.id, { min: 1 }),req.user);
    if(!policy.financial(req.user))return present(req,a);
    const v = await notifications.appointmentVars(req.tenant, a);
    const text = `Ciao ${a.first_name || ''}, ti ricordiamo l'appuntamento da ${req.tenant.settings.brand.name} ${v.data} alle ${v.ora}.`;
    return present(req,{ ...a, wa_link: a.phone ? notifications.waLink(a.phone, text) : null, manage_url: v.link });
  });

  r.get('/api/admin/availability', async req => {
    auth.require(req.user, 'agenda.view');
    const ids = String(req.query.services || '').split(',').filter(Boolean).map(x => U.int(x, { min: 1 }));
    const av=await booking.availability(req.tenant, { date: req.query.date, serviceIds: ids, staffId: scopedStaff(req)||req.query.staff||null, publicMode: false });
    if(!policy.financial(req.user))delete av.plan.price_cents;
    return av;
  });

  r.post('/api/admin/appointments', async req => {
    auth.require(req.user, 'agenda.edit','agenda.own');
    const t = req.tenant;
    const b = await H.parseJson(req);
    if(policy.ownCalendar(req.user)) {
      if(!req.user.staff_id || (b.staff_id && +b.staff_id!==req.user.staff_id))throw H.forbidden();
      b.staff_id=req.user.staff_id;b.force_outside_hours=false;
      if(b.customer?.email)throw H.forbidden('Email cliente non accessibile a questo ruolo');
    }
    let customerId = b.customer_id ? U.int(b.customer_id, { min: 1 }) : null;
    let customer = null;
    if (!customerId && b.customer) {
      customer = {
        first_name: U.str(b.customer.first_name, { required: true, max: 60, name: 'Nome' }), last_name: U.str(b.customer.last_name, { max: 60 }),
        phone: U.phone(b.customer.phone), email: U.email(b.customer.email), consent_privacy: U.bool(b.customer.consent_privacy),
        consent_marketing:auth.can(req.user,'clients.edit')?U.bool(b.customer.consent_marketing):undefined, audience: AUDV(b.customer.audience),
        notes:auth.can(req.user,'clients.edit')?U.str(b.customer.notes,{max:2000}):null,
      };
    }
    let repeat = null;
    if (b.repeat?.until) {
      const until = U.date(b.repeat.until, { required: true });
      const every = U.int(b.repeat.every_weeks || 1, { min: 1, max: 12 });
      if (until < U.date(b.date, { required: true })) throw H.bad('La data finale deve essere uguale o successiva alla prima data');
      const dates = [];
      for (let d = U.addDays(b.date, 7 * every); d <= until; d = U.addDays(d, 7 * every)) {
        if (dates.length >= 51) throw H.bad('La ricorrenza può includere al massimo 52 appuntamenti');
        dates.push(d);
      }
      if (dates.length) repeat = { every, dates };
    } else if (b.repeat?.count > 1) {
      const every=U.int(b.repeat.every_weeks||1,{min:1,max:12});
      const count=U.int(b.repeat.count,{min:2,max:26});
      repeat={every,dates:Array.from({length:count-1},(_,i)=>U.addDays(b.date,7*every*(i+1)))};
    }
    const base = {
      tenant: t, time: b.time, serviceIds: b.service_ids,serviceRows:b.service_rows,actor:req.user, staffId: b.staff_id, customerId, customer,
      notes: U.str(b.notes, { max: 1000 }), internalNotes: U.str(b.internal_notes, { max: 2000 }),
      status: b.status ? U.oneOf(b.status, ['in_attesa', 'confermato', 'arrivato', 'in_lavorazione'], 'Stato') : 'confermato',
      requestedStaff: U.bool(b.requested_staff),
      userId: req.user.id, publicMode: false, forceOutsideHours: auth.can(req.user,'agenda.edit') && U.bool(b.force_outside_hours),
    };
    const created = []; const skipped = [];
    const group = repeat ? crypto.randomUUID() : null;
    const batch=await db.tx(async client=>{
      if(customer?.phone){
        const duplicate=await customerDedupe.findPhoneDuplicate(client,t.id,customer.phone);
        if(duplicate){
          let visible=true;
          if(policy.ownCalendar(req.user))visible=!!await client.one(`SELECT 1 FROM appointments a WHERE a.tenant_id=$1 AND a.customer_id=$2
            AND (a.staff_id=$3 OR EXISTS(SELECT 1 FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$3))`,
          [t.id,duplicate.id,req.user.staff_id||-1]);
          throw H.conflict(visible
            ? 'Questo numero è già associato a un cliente. Cercalo e seleziona la scheda esistente.'
            : 'Questo numero è già associato a una scheda non accessibile con il tuo ruolo. Chiedi alla Reception di associare il cliente.',
          visible?{id:duplicate.id}:undefined);
        }
      }
      const first=await booking.createAppointment({ ...base, client, date: b.date, recurrenceGroup: group });
      created.push(first);
      if (repeat) {
        for (const d of repeat.dates) {
          try { created.push(await booking.createAppointment({ ...base, client, customer: null, customerId: first.customer_id, date: d, recurrenceGroup: group })); }
          catch (e) { if (e.status === 409 || e.status === 400) skipped.push({ date: d, reason: e.message }); else throw e; }
        }
      }
      return first;
    });
    const first=batch;
    for (const a of created) hooks.onCreated(t, a, { notify: true });
    await audit(req, 'create', 'appointment', first.id, { count: created.length, force_outside_hours: base.forceOutsideHours });
    const loaded = await loadAppt(t, first.id);
    const email_warning = emailWarning(loaded, 'create');
    return { ok: true, appointment: present(req, loaded), created: created.length, skipped, ...(email_warning ? { email_warning } : {}) };
  });

  // Spostamento (drag & drop), cambio operatore, modifica durata, note
  r.patch('/api/admin/appointments/:id', async req => {
    auth.require(req.user,'agenda.edit','agenda.own');
    const t = req.tenant;
    const id = U.int(req.params.id, { min: 1 });
    const cur = await loadAppt(t, id,req.user);
    const b = await H.parseJson(req);
    const moving = b.date || b.time || b.staff_id || b.duration_min;
    if (!canTouch(req.user, cur)) throw H.forbidden();
    if(cur.customer_departed_at&&(moving||b.customer_id!==undefined||b.notes!==undefined))
      throw H.conflict('Uscita registrata: non puoi spostare o riassegnare l’appuntamento.');
    if(moving && policy.ownCalendar(req.user) && b.staff_id && +b.staff_id!==req.user.staff_id)throw H.forbidden();
    if(b.customer_id!==undefined)auth.require(req.user,'clients.edit');
    if(!policy.editable(cur) && (moving || b.notes!==undefined || b.customer_id!==undefined))policy.assertMutable(cur);
    let upd = cur;
    if (moving) {
      upd = await booking.rescheduleAppointment(t, id, {
        date: b.date || U.localParts(new Date(cur.starts_at)).date, time: b.time || U.localParts(new Date(cur.starts_at)).time,
        staffId: b.staff_id, durationMin: b.duration_min, version: b.version,
        forceOutsideHours: auth.can(req.user,'agenda.edit') && !policy.ownCalendar(req.user) && U.bool(b.force_outside_hours), actor:req.user,
        fields:{notes:b.notes===undefined?null:U.str(b.notes,{max:1000})||'',internalNotes:b.internal_notes===undefined?null:U.str(b.internal_notes,{max:2000})||'',customerId:b.customer_id?U.int(b.customer_id,{min:1}):null},
      });
      hooks.onRescheduled(t, upd, { notify: true });
    }
    if (!moving && (b.notes !== undefined || b.internal_notes !== undefined || b.customer_id !== undefined)) {
      if (b.customer_id) { const ok = await db.one('SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2', [t.id, U.int(b.customer_id)]); if (!ok) throw H.bad('Cliente non valido'); }
      const row = await db.tx(async c=>{
        const locked=await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,id]);
        policy.assertScope(req.user,locked,true);
        if(!policy.editable(locked)) {
          if(b.notes!==undefined||b.customer_id!==undefined)policy.assertMutable(locked);
          if(b.internal_notes!==undefined && b.internal_notes!==locked.internal_notes)throw H.conflict('Usa Aggiungi nota: le note precedenti non sono modificabili.');
        }
        return c.one(`UPDATE appointments SET customer_notes=COALESCE($3, customer_notes), internal_notes=COALESCE($4, internal_notes),
                                  customer_id=COALESCE($5, customer_id), version=version+1, updated_at=now()
                                 WHERE tenant_id=$1 AND id=$2 AND ($6::int IS NULL OR version=$6 OR $7) RETURNING *`,
        [t.id, id, b.notes === undefined ? null : U.str(b.notes, { max: 1000 }) || '', b.internal_notes === undefined ? null : U.str(b.internal_notes, { max: 2000 }) || '',
          b.customer_id ? U.int(b.customer_id) : null, moving ? null : (b.version ?? null), !!moving]);
      });
      if (!row) throw H.conflict('L’appuntamento è stato modificato da un altro utente. Ricarica.');
      hooks.changed(t, row, 'updated');
    }
    await audit(req, 'update', 'appointment', id, { moved: !!moving, force_outside_hours: !!(moving && auth.can(req.user,'agenda.edit') && U.bool(b.force_outside_hours)) });
    const loaded = await loadAppt(t, id);
    const email_warning = moving ? emailWarning(loaded, 'move') : null;
    return { ...present(req, loaded), ...(email_warning ? { email_warning } : {}) };
  });

  r.post('/api/admin/appointments/:id/status', async req => {
    auth.require(req.user,'agenda.edit','agenda.own');
    const t = req.tenant;
    const id = U.int(req.params.id, { min: 1 });
    const cur = await loadAppt(t, id,req.user);
    if (!canTouch(req.user, cur)) throw H.forbidden();
    const b = await H.parseJson(req);
    if(cur.customer_departed_at&&b.status!==cur.status)throw H.conflict('Uscita registrata: completa il checkout senza riaprire lo stato.');
    if(b.status==='cancellato' && b.scope==='future') {
      const rows=await booking.cancelSeries(t,id,{version:b.version,staffId:scopedStaff(req),reason:U.str(b.reason,{max:300})});
      for(const row of rows)hooks.onStatus(t,row,'confermato',{notify:true});
      await audit(req,'cancel_series','appointment',id,{ids:rows.map(a=>a.id)});
      const loaded = await loadAppt(t,id);
      const email_warning = emailWarning(loaded, 'cancel');
      return {...present(req, loaded),cancelled_count:rows.length, ...(email_warning ? { email_warning } : {})};
    }
    const upd = await booking.setStatus(t, id, b.status, { version: b.version, reason: U.str(b.reason, { max: 300 }),actor:req.user });
    hooks.onStatus(t, upd, cur.status, { notify: true });
    await audit(req, 'status', 'appointment', id, { from: cur.status, to: upd.status });
    const loaded = await loadAppt(t, id);
    const email_warning = (upd.status === 'cancellato' && cur.status !== 'cancellato')
      ? emailWarning(loaded, 'cancel')
      : (upd.status === 'confermato' && cur.status === 'in_attesa')
        ? emailWarning(loaded, 'confirm')
        : null;
    return { ...present(req, loaded), ...(email_warning ? { email_warning } : {}) };
  });
  // Promemoria WhatsApp: l'invio lo fa il salone dal proprio WhatsApp, qui si conta solo quante volte è stato aperto.
  r.post('/api/admin/appointments/:id/whatsapp-reminder',async req=>{
    auth.require(req.user,'agenda.view');
    if(req.user.role==='base')throw H.forbidden();
    const id=U.int(req.params.id,{min:1});
    const a=await loadAppt(req.tenant,id,req.user);
    const row=await db.one('UPDATE appointments SET wa_reminders=wa_reminders+1 WHERE tenant_id=$1 AND id=$2 RETURNING wa_reminders',[req.tenant.id,a.id]);
    await audit(req,'whatsapp_reminder','appointment',id);
    return { wa_reminders: row.wa_reminders };
  });

  r.post('/api/admin/appointments/:id/notes',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const b=await H.parseJson(req),id=U.int(req.params.id,{min:1});
    const text=U.str(b.text,{required:true,max:2000,name:'Nota'});
    const row=await db.tx(async c=>{
      const a=await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenant.id,id]);
      if(!a)throw H.notFound();policy.assertScope(req.user,a,true);
      if(+b.version!==a.version)throw H.conflict('Appuntamento modificato: ricarica la scheda.');
      const entry=`${new Intl.DateTimeFormat('it-IT',{timeZone:U.TZ,dateStyle:'short',timeStyle:'short'}).format(new Date())} · ${req.user.display_name||req.user.username}\n${text}`;
      return c.one(`UPDATE appointments SET internal_notes=concat_ws(E'\\n\\n',NULLIF(internal_notes,''),$3::text),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.tenant.id,id,entry]);
    });hooks.changed(req.tenant,row,'note');await audit(req,'add_note','appointment',id);
    return present(req,await loadAppt(req.tenant,id));
  });
  r.post('/api/admin/appointments/:id/departure',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const id=U.int(req.params.id,{min:1});
    const event=await db.tx(async c=>{
      const a=await c.one(`SELECT ap.*,ARRAY(SELECT DISTINCT COALESCE(x.staff_id,ap.staff_id) FROM appointment_services x
        WHERE x.tenant_id=ap.tenant_id AND x.appointment_id=ap.id) assigned_staff_ids
        FROM appointments ap WHERE ap.tenant_id=$1 AND ap.id=$2 FOR UPDATE`,[req.tenant.id,id]);
      if(!a)throw H.notFound('Appuntamento non trovato');
      policy.assertScope(req.user,a,true);
      if(!canTouch(req.user,a))throw H.forbidden();
      if(!['arrivato','in_lavorazione'].includes(a.status))throw H.conflict('Registra l’uscita solo per un cliente arrivato o in lavorazione.');
      if(U.localParts(new Date(a.starts_at)).date!==U.todayLocal())throw H.bad('Registra l’uscita nel giorno dell’appuntamento.');
      if(+new Date(a.starts_at)>Date.now())throw H.bad('Puoi registrare l’uscita solo dopo l’inizio dell’appuntamento.');
      const existing=await c.one(`SELECT created_at FROM audit_log WHERE tenant_id=$1 AND action='customer_departure'
        AND entity='appointment' AND entity_id=$2 ORDER BY id LIMIT 1`,[req.tenant.id,String(id)]);
      if(existing)return {already:true,created_at:existing.created_at,appointment:a};
      const saved=await c.one(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data,ip)
        VALUES($1,$2,'customer_departure','appointment',$3,$4,$5) RETURNING created_at`,
      [req.tenant.id,req.user.id,String(id),{staff_id:a.staff_id,status:a.status},req.ip]);
      return {already:false,created_at:saved.created_at,appointment:a};
    });
    if(!event.already)hooks.changed(req.tenant,event.appointment,'departure');
    return {...present(req,await loadAppt(req.tenant,id)),departure_already_recorded:event.already};
  });
  r.put('/api/admin/appointments/:id/customer',async req=>{
    auth.require(req.user,'clients.edit');
    const b=await H.parseJson(req),id=U.int(req.params.id,{min:1});
    await db.tx(async c=>{
      const a=await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenant.id,id]);
      if(!a||!a.customer_id)throw H.notFound('Cliente non presente');policy.assertMutable(a);
      if(+b.version!==a.version)throw H.conflict('Appuntamento modificato: ricarica la scheda.');
      const phone=U.phone(b.phone);
       const duplicate=await customerDedupe.findPhoneDuplicate(c,req.tenant.id,phone,a.customer_id);
       if(duplicate)throw H.conflict('Questo numero è già associato a un’altra scheda cliente.',{id:duplicate.id});
      await c.query('UPDATE customers SET first_name=$3,last_name=$4,phone=$5,phone_norm=$6,email=$7 WHERE tenant_id=$1 AND id=$2',
        [req.tenant.id,a.customer_id,U.str(b.first_name,{required:true,max:60}),U.str(b.last_name,{max:60}),phone,U.normPhone(phone),U.email(b.email)]);
      await c.query('UPDATE appointments SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[req.tenant.id,id]);
    });await audit(req,'update_contacts','appointment',id);
    const a=await loadAppt(req.tenant,id);hooks.changed(req.tenant,a,'customer');return present(req,a);
  });
  r.post('/api/admin/appointments/:id/services',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const id=U.int(req.params.id,{min:1}),a=await loadAppt(req.tenant,id,req.user),b=await H.parseJson(req);
    policy.assertScope(req.user,a,true);
    if(a.customer_departed_at)throw H.conflict('Uscita registrata: non puoi aggiungere servizi a questo appuntamento.');
    const updated=await booking.addService(req.tenant,id,U.int(b.service_id,{min:1}),b.version,req.user,{staffId:b.staff_id||null});
    hooks.changed(req.tenant,updated,'service');await audit(req,'add_service','appointment',id);
    return present(req,await loadAppt(req.tenant,id));
  });
  r.patch('/api/admin/appointments/:id/services/:itemId',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const id=U.int(req.params.id,{min:1}),itemId=U.int(req.params.itemId,{min:1}),a=await loadAppt(req.tenant,id,req.user),b=await H.parseJson(req);
    policy.assertScope(req.user,a,true);
    if(a.customer_departed_at)throw H.conflict('Uscita registrata: non puoi modificare i servizi di questo appuntamento.');
    const updated=await booking.updateServiceItem(req.tenant,id,itemId,{
      durationMin:b.duration_min,
      staffId:b.staff_id,
      time:b.time,
      version:b.version,
      forceOutsideHours:auth.can(req.user,'agenda.edit')&&!policy.ownCalendar(req.user)&&U.bool(b.force_outside_hours),
      actor:req.user,
    });
    hooks.changed(req.tenant,updated,'service');
    await audit(req,'update_service_item','appointment',id,{item_id:itemId,duration_min:b.duration_min,staff_id:b.staff_id,time:b.time});
    return present(req,await loadAppt(req.tenant,id));
  });
  r.post('/api/admin/appointments/:id/services/:itemId/split',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const id=U.int(req.params.id,{min:1}),itemId=U.int(req.params.itemId,{min:1}),a=await loadAppt(req.tenant,id,req.user),b=await H.parseJson(req);
    policy.assertScope(req.user,a,true);
    if(a.customer_departed_at)throw H.conflict('Uscita registrata: non puoi dividere questo appuntamento.');
    const res=await booking.splitServiceItem(req.tenant,id,itemId,b.version,req.user);
    hooks.changed(req.tenant,res.original,'split');
    hooks.changed(req.tenant,res.created,'created');
    await audit(req,'split_service_item','appointment',id,{item_id:itemId,new_appointment_id:res.created.id});
    return {original:present(req,await loadAppt(req.tenant,id)),created:present(req,await loadAppt(req.tenant,res.created.id))};
  });
  r.post('/api/admin/appointments/:id/rebook',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const old=await loadAppt(req.tenant,U.int(req.params.id,{min:1}),req.user),b=await H.parseJson(req);
    policy.assertMutable(old);
    if(old.customer_departed_at)throw H.conflict('Uscita registrata: non puoi creare una copia da questo appuntamento.');
    policy.assertScope(req.user,old,true);
    if(b.version!==undefined&&+b.version!==old.version)throw H.conflict('Appuntamento modificato: ricarica la scheda.');
    const staff=scopedStaff(req)||U.int(b.staff_id||old.staff_id,{min:1});
    if(scopedStaff(req)&&b.staff_id&&+b.staff_id!==staff)throw H.forbidden();
    const snapshots=await booking.snapshotItems(db,req.tenant.id,old.id);
    U.date(b.date,{required:true});if(!U.TIME_RE.test(b.time||''))throw H.bad('Orario non valido');
    const detailed=require('../lib/appointment-layout').complex(snapshots,old);
    const rows=detailed?snapshots.map(s=>({service_id:s.service_id,duration_min:Math.round((new Date(s.ends_at)-new Date(s.starts_at))/60000),
      staff_id:(s.staff_id||old.staff_id)===old.staff_id?staff:s.staff_id,
      time:U.localParts(new Date(+U.localToUtc(b.date,b.time)+(+new Date(s.starts_at))-(+new Date(old.starts_at)))).time})):undefined;
    const a=await booking.createAppointment({tenant:req.tenant,date:b.date,time:b.time,staffId:staff,customerId:old.customer_id,
      serviceRows:rows,actor:req.user,forceOutsideHours:auth.can(req.user,'agenda.edit')&&!policy.ownCalendar(req.user)&&U.bool(b.force_outside_hours),
      serviceIds:old.services.map(s=>s.service_id),serviceSnapshots:snapshots.map(s=>({name:s.name,price_cents:s.price_cents,
        duration_min:Math.round((new Date(s.ends_at)-new Date(s.starts_at))/60000),processing_start_min:s.processing_start_min,processing_min:s.processing_min,buffer_min:s.buffer_min})),
      status:'confermato',userId:req.user.id,publicMode:false});
    hooks.onCreated(req.tenant,a,{notify:true});await audit(req,'rebook','appointment',a.id,{copied_from:old.id,force_outside_hours:auth.can(req.user,'agenda.edit')&&U.bool(b.force_outside_hours)});
    const loaded = await loadAppt(req.tenant, a.id);
    const email_warning = emailWarning(loaded, 'create');
    return { ...present(req, loaded), ...(email_warning ? { email_warning } : {}) };
  });
};

function AUDV(v) { return ['donna', 'uomo', 'bambino'].includes(v) ? v : null; }
