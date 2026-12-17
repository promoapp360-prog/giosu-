'use strict';
// Assegnazioni per riga: usa le colonne e gli snapshot già esistenti.
const db=require('./db'),U=require('./util'),H=require('./http'),policy=require('./appointment-policy');
const engine=()=>require('./booking');
const duration=it=>Math.round((new Date(it.ends_at)-new Date(it.starts_at))/60000);
function complex(items,a){
  let next=+new Date(a.starts_at);
  return items.some(it=>{const result=(it.staff_id||a.staff_id)!==a.staff_id||+new Date(it.starts_at)!==next;next=+new Date(it.ends_at);return result;});
}
function validate(items){
  if(!items.length||items.length>8)throw H.bad('Seleziona da 1 a 8 servizi');
  for(const it of items){
    const d=duration(it);
    if(d<5||d>720||d%5||!Number.isFinite(d))throw H.bad('Durata servizio: da 5 a 720 minuti, a passi di cinque');
    if((it.processing_start_min||0)+(it.processing_min||0)>d)throw H.bad(`La durata di ${it.name} non può essere inferiore ai suoi tempi di posa`);
  }
}
async function authorize(c,tenant,a,actor,items){
  if(!actor)return;
  items=items||await engine().snapshotItems(c,tenant.id,a.id);
  policy.assertScope(actor,{...a,assigned_staff_ids:[...new Set(items.map(x=>x.staff_id||a.staff_id))]},true);
}
async function occupy(c,tenant,a,items,{checkProcessing=false}={}){
  const B=engine();validate(items);
  const ids=[...new Set(items.map(it=>it.staff_id||a.staff_id))].sort((a,b)=>a-b),all=[];
  for(const id of ids)await B.lockStaff(c,id);
  // Solo gestionale: il salone può sovrapporre righe e appuntamenti sullo stesso operatore (doppioni).
  // Restano protetti ferie, permessi, chiusure e blocchi (assertNoAbsence qui sotto).
  for(const it of items){
    const sid=it.staff_id||a.staff_id;
    const svc={...it,duration_min:duration(it),buffer_min:items.some(x=>x!==it&&(x.staff_id||a.staff_id)===sid&&+new Date(x.starts_at)===+new Date(it.ends_at))?0:it.buffer_min};
    const plan=B.buildPlan([svc]);
    for(const [s,e] of plan.blocks)all.push({staff:sid,start:new Date(+new Date(it.starts_at)+s*60000),end:new Date(+new Date(it.starts_at)+e*60000)});
    await B.assertNoAbsence(c,tenant.id,sid,it.starts_at,it.ends_at);
  }
  all.sort((a,b)=>a.staff-b.staff||a.start-b.start);
  await c.query('DELETE FROM busy_blocks WHERE tenant_id=$1 AND appointment_id=$2',[tenant.id,a.id]);
  for(const b of all)await B.insertBlock(c,tenant.id,a.id,b.staff,b.start,b.end,true);
}
async function create(opts){
  const B=engine(),{tenant}=opts;
  if(opts.publicMode)throw H.bad('Assegnazioni personalizzate disponibili soltanto nel gestionale');
  if(!Array.isArray(opts.serviceRows)||!opts.serviceRows.length||opts.serviceRows.length>8)throw H.bad('Seleziona da 1 a 8 servizi');
  const run=async c=>{
    await c.query('SAVEPOINT create_layout');
    try{
    const services=await B.loadServices(c,tenant.id,opts.serviceRows.map(r=>r?.service_id));
    const base=U.toMin(opts.time);
    const items=services.map((service,i)=>{
      const row=opts.serviceRows[i],snapshot=opts.serviceSnapshots?.[i];
      if(!row||!U.TIME_RE.test(row.time||''))throw H.bad('Orario della riga non valido');
      const d=U.int(row.duration_min??service.duration_min,{min:5,max:720}),minute=U.toMin(row.time);
      if(minute%5!==0)throw H.bad('L’orario della riga deve rispettare intervalli di 5 minuti');
      if(minute<base||minute+d>1440||i===0&&minute!==base)throw H.bad('I servizi devono iniziare nella giornata, a partire dall’orario dell’appuntamento');
      const staff=U.int(row.staff_id||opts.staffId,{min:1,required:true,name:'Operatore'});
      if(opts.actor&&policy.ownCalendar(opts.actor)&&staff!==opts.actor.staff_id)throw H.forbidden();
      const customBuffer = row.buffer_min !== undefined && row.buffer_min !== null && row.buffer_min !== '' ? U.int(row.buffer_min, { min: 0, max: 120 }) : undefined;
      return {...service,...snapshot,service_id:service.id,staff_id:staff,
        buffer_min: customBuffer !== undefined ? customBuffer : (snapshot?.buffer_min ?? service.buffer_min ?? 0),
        requested_staff: row.requested_staff !== undefined ? Boolean(row.requested_staff) : Boolean(opts.requestedStaff),
        starts_at:U.localToUtc(opts.date,row.time),
        ends_at:new Date(+U.localToUtc(opts.date,row.time)+d*60000)};
    });
    if(!opts.serviceSnapshots)for(const item of items)item.price_cents=(await require('./service-pricing').resolve(c,tenant.id,[{...item,id:item.service_id}],item.staff_id))[0].price_cents;
    validate(items);
    for(const it of items){
      if(!(await B.staffCandidates(c,tenant.id,[{id:it.service_id}],it.staff_id)).length)throw H.bad('Operatore non attivo o non abilitato a un servizio');
      if(!opts.forceOutsideHours){
        const staff=await c.one('SELECT * FROM staff WHERE tenant_id=$1 AND id=$2 AND active',[tenant.id,it.staff_id]);
        B.assertWithinWorkingHours(tenant,staff,it.starts_at,it.ends_at);
      }
    }
    let customerId=opts.customerId||null;
    if(!customerId&&opts.customer)customerId=(await B.upsertCustomer(c,tenant.id,opts.customer)).id;
    if(customerId&&!await c.one('SELECT id FROM customers WHERE tenant_id=$1 AND id=$2',[tenant.id,customerId]))throw H.bad('Cliente non valido');
    const start=items[0].starts_at,end=new Date(Math.max(...items.map(i=>+i.ends_at)));
    const marks=B.initialReminderMarks(tenant,start);
    const a=await c.one(`INSERT INTO appointments(tenant_id,customer_id,staff_id,starts_at,ends_at,status,source,customer_notes,internal_notes,total_cents,manage_token,created_by,recurrence_group,reminder_sent_at,reminder_2h_sent_at,requested_staff)
      VALUES($1,$2,$3,$4,$5,$6,'staff',$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [tenant.id,customerId,items[0].staff_id,start,end,opts.status||'confermato',opts.notes||null,opts.internalNotes||null,
        items.reduce((n,i)=>n+i.price_cents,0),U.token(18),opts.userId||null,opts.recurrenceGroup||null,marks.reminderSentAt,marks.reminder2hSentAt,items.some(i=>i.requested_staff)]);
    for(const [sort,it] of items.entries())await c.query(`INSERT INTO appointment_services(tenant_id,appointment_id,service_id,name,price_cents,starts_at,ends_at,sort,staff_id,processing_start_snapshot,processing_snapshot,buffer_snapshot,requested_staff)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[tenant.id,a.id,it.service_id,it.name,it.price_cents,it.starts_at,it.ends_at,sort,it.staff_id,it.processing_start_min||0,it.processing_min||0,it.buffer_min||0,Boolean(it.requested_staff)]);
    await occupy(c,tenant,a,items,{checkProcessing:true});
    await c.query('RELEASE SAVEPOINT create_layout');
    return a;
    }catch(e){
      await c.query('ROLLBACK TO SAVEPOINT create_layout');await c.query('RELEASE SAVEPOINT create_layout');throw e;
    }
  };
  return opts.client?run(opts.client):db.tx(run);
}
async function reschedule(c,tenant,a,items,opts){
  const B=engine();await authorize(c,tenant,a,opts.actor,items);
  if(opts.publicMode)throw H.bad('Per spostare una prenotazione con più assegnazioni contatta il salone');
  const start=opts.date&&opts.time?U.localToUtc(U.date(opts.date),opts.time):new Date(a.starts_at);
  if(opts.time&&!U.TIME_RE.test(opts.time))throw H.bad('Orario non valido');
  const delta=start-new Date(a.starts_at);
  for(const it of items){
    it.staff_id=opts.staffId&&(it.staff_id||a.staff_id)===a.staff_id?U.int(opts.staffId,{min:1}):it.staff_id||a.staff_id;
    it.starts_at=new Date(+new Date(it.starts_at)+delta);it.ends_at=new Date(+new Date(it.ends_at)+delta);
  }
  if(opts.durationMin){
    const last=items.reduce((best,it)=>it.ends_at>best.ends_at?it:best);
    const end=+start+U.int(opts.durationMin,{min:5,max:720})*60000;
    if(items.some(it=>it!==last&&+it.ends_at>=end))throw H.bad('La nuova durata deve lasciare spazio a tutti i servizi già assegnati');
    last.ends_at=new Date(end);
  }
  if(items.some(it=>U.localParts(it.starts_at).date!==U.localParts(start).date||U.localParts(new Date(+it.ends_at-1)).date!==U.localParts(start).date))throw H.bad('Scegli un orario che mantenga tutti i servizi nella stessa giornata');
  for(const it of items)if(!(await B.staffCandidates(c,tenant.id,[{id:it.service_id}],it.staff_id)).length)throw H.bad('Operatore non attivo o non abilitato al servizio');
  if(!opts.forceOutsideHours){
    for(const it of items){
      const staff=await c.one('SELECT * FROM staff WHERE tenant_id=$1 AND id=$2 AND active',[tenant.id,it.staff_id||a.staff_id]);
      B.assertWithinWorkingHours(tenant,staff,it.starts_at,it.ends_at);
    }
  }
  await occupy(c,tenant,a,items,{checkProcessing:true});
  for(const it of items)await c.query('UPDATE appointment_services SET starts_at=$3,ends_at=$4,staff_id=$5 WHERE tenant_id=$1 AND id=$2',[tenant.id,it.id,it.starts_at,it.ends_at,it.staff_id]);
  const end=new Date(Math.max(...items.map(i=>+i.ends_at)));
  const marks=B.initialReminderMarks(tenant,start);
  return c.one(`UPDATE appointments SET starts_at=$3,ends_at=$4,staff_id=$5,version=version+1,updated_at=now(),reminder_sent_at=$9,reminder_2h_sent_at=$10,
    customer_notes=COALESCE($6,customer_notes),internal_notes=COALESCE($7,internal_notes),customer_id=COALESCE($8,customer_id)
    WHERE tenant_id=$1 AND id=$2 RETURNING *`,[tenant.id,a.id,start,end,items[0].staff_id,opts.fields?.notes??null,opts.fields?.internalNotes??null,opts.fields?.customerId||null,marks.reminderSentAt,marks.reminder2hSentAt]);
}
module.exports={complex,validate,authorize,occupy,create,reschedule};
