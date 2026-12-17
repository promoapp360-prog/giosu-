'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Readable}=require('node:stream');
const U=require('../server/lib/util');
test('agenda 1A: righe, occupazione, ruoli, blocchi e regressione finanziaria',{skip:process.env.RUN_WAITLIST_DB_TEST!=='1'},async t=>{
  const db=require('../server/lib/db'),booking=require('../server/lib/booking'),{hydrate}=require('../server/lib/tenant'),{Router}=require('../server/lib/http');
  const hooks=require('../server/lib/hooks'),saved={query:db.query,one:db.one,many:db.many,tx:db.tx},oldHooks={...hooks},client=await db.pool.connect();
  let queue=Promise.resolve(),n=0;
  const query=(s,p)=>{const next=queue.then(()=>client.query(s,p));queue=next.catch(()=>{});return next;};
  const q={query,one:async(s,p)=>(await query(s,p)).rows[0]||null,many:async(s,p)=>(await query(s,p)).rows};
  await client.query('BEGIN');
  try{
    Object.assign(db,q,{tx:async fn=>{const sp=`rapid_${++n}`;await query(`SAVEPOINT ${sp}`);try{const value=await fn(q);await query(`RELEASE SAVEPOINT ${sp}`);return value;}catch(e){await query(`ROLLBACK TO SAVEPOINT ${sp}`);await query(`RELEASE SAVEPOINT ${sp}`);throw e;}}});
    for(const key of ['onCreated','onRescheduled','onStatus','changed'])hooks[key]=()=>{};
    const salon=hydrate(await q.one(`INSERT INTO tenants(slug,name) VALUES($1,'Agenda sintetica') RETURNING *`,[`rapid-${randomUUID()}`]));
    salon.settings.hours=Object.fromEntries(Array.from({length:7},(_,day)=>[day,[['00:00','23:59']]]));
    const foreign=hydrate(await q.one(`INSERT INTO tenants(slug,name) VALUES($1,'Altro sintetico') RETURNING *`,[`rapid-other-${randomUUID()}`]));
    const staff=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Primo test') RETURNING *`,[salon.id]);
    const second=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Secondo test') RETURNING *`,[salon.id]);
    const foreignStaff=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Altro test') RETURNING *`,[foreign.id]);
    const owner=await q.one(`INSERT INTO users(tenant_id,username,password_hash,role) VALUES($1,'rapid-test','not-a-real-login','admin') RETURNING *`,[salon.id]);
    const operator={...owner,role:'operator',staff_id:staff.id},otherOperator={...operator,staff_id:second.id},base={...otherOperator,role:'base'},reception={...owner,role:'receptionist'};
    const customer=await q.one(`INSERT INTO customers(tenant_id,first_name,phone,email) VALUES($1,'Cliente test','+390000000000','test@example.invalid') RETURNING *`,[salon.id]);
    const basic=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min,buffer_min) VALUES($1,'donna','Taglio test',2000,20,5) RETURNING *`,[salon.id]);
    const pose=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min,processing_start_min,processing_min,buffer_min)
      VALUES($1,'donna','Colore test',5000,60,10,30,10) RETURNING *`,[salon.id]);
    const foreignService=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min) VALUES($1,'donna','Altro test',1,20) RETURNING *`,[foreign.id]);
    const router=new Router();for(const route of ['admin-agenda','admin-agenda-tools','admin-core','admin-clients','admin-cash','public-api'])require(`../server/routes/${route}`)(router);
    async function req(method,path,body,user=owner,queryParams={}){
      const m=router.match(method,path);assert.ok(m,`${method} ${path}`);
      const stream=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
      Object.assign(stream,{tenant:salon,user,params:m.params,query:queryParams,ip:'synthetic',headers:{},socket:{}});
      return m.handlers[0](stream,{});
    }
    const date=U.addDays(U.todayLocal(),7),next=U.addDays(date,1);
    let appt;
    const rows=()=>[{service_id:pose.id,staff_id:staff.id,time:'10:00',duration_min:60},{service_id:basic.id,staff_id:second.id,time:'11:10',duration_min:25}];
    await t.test('import Treatwell riservato al proprietario',async()=>{
      await assert.rejects(req('POST','/api/admin/customers/import/treatwell/preview',{},reception),error=>error.status===403);
    });
    await t.test('ricerca per cognome, cognome nome e spazi ripetuti senza cambiare i permessi',async()=>{
      await q.query(`UPDATE customers SET first_name='Anna Maria',last_name='De Test',notes='Nota precedente sintetica' WHERE id=$1`,[customer.id]);
      for(const search of ['De Test','De Test Anna','  Test   Anna  ','anna maria']){
        const found=await req('GET','/api/admin/customers',null,owner,{q:search});
        assert.ok(found.rows.some(c=>c.id===customer.id),search);
      }
      const percent=await req('GET','/api/admin/customers',null,owner,{q:'%'});
      assert.equal(percent.rows.length,0);
      const detail=await req('GET',`/api/admin/customers/${customer.id}`,null,owner);
      assert.equal(detail.customer.notes,'Nota precedente sintetica');
      const limited=await req('GET','/api/admin/customers',null,operator,{q:'De Test'});
      assert.equal(limited.rows.length,0,'non deve mostrare clienti senza appuntamenti dell’operatore');
    });
    await t.test('abbinamenti servizi validati, bidirezionali e filtrati per prenotabilità online',async()=>{
      const saved=await req('PUT',`/api/admin/services/${pose.id}/related`,{related_service_ids:[basic.id]});
      assert.deepEqual(saved.related_service_ids,[basic.id]);
      const services=await req('GET','/api/admin/r/services');
      assert.deepEqual(services.find(s=>s.id===pose.id).related_service_ids,[basic.id]);
      assert.deepEqual(services.find(s=>s.id===basic.id).related_service_ids,[pose.id]);
      const catalog=await req('GET','/api/public/catalog');
      assert.deepEqual(catalog.services.find(s=>s.id===pose.id).related_service_ids,[basic.id]);
      await q.query('UPDATE services SET online_bookable=false WHERE id=$1',[basic.id]);
      const hidden=await req('GET','/api/public/catalog');
      assert.deepEqual(hidden.services.find(s=>s.id===pose.id).related_service_ids,[]);
      await q.query('UPDATE services SET online_bookable=true WHERE id=$1',[basic.id]);
      await assert.rejects(req('PUT',`/api/admin/services/${pose.id}/related`,{related_service_ids:[pose.id]}),{status:400});
      await assert.rejects(req('PUT',`/api/admin/services/${pose.id}/related`,{related_service_ids:[foreignService.id]}),{status:400});
    });
    await t.test('creazione per riga, posa libera e buffer protetto per ogni operatore',async()=>{
      const r=await req('POST','/api/admin/appointments',{date,time:'10:00',staff_id:staff.id,customer_id:customer.id,service_rows:rows()});
      appt=r.appointment;assert.equal(appt.services.length,2);assert.equal(appt.services[1].staff_id,second.id);assert.equal(appt.total_cents,7000);
      assert.equal(U.localParts(new Date(appt.ends_at)).time,'11:35');
      const busy=await q.many('SELECT staff_id,lower(during) s,upper(during) e FROM busy_blocks WHERE appointment_id=$1 ORDER BY lower(during)',[appt.id]);
      assert.equal(busy.length,3);assert.equal(busy[2].staff_id,second.id);assert.equal(U.localParts(new Date(busy[2].e)).time,'11:40');
      await booking.createAppointment({tenant:salon,date,time:'10:10',staffId:staff.id,serviceIds:[basic.id],publicMode:false});
      // Il buffer resta occupato per le prenotazioni online; dal gestionale il doppione è consentito (vedi test dedicato).
      await assert.rejects(booking.assertFree(q,salon.id,second.id,[[U.localToUtc(date,'11:35'),U.localToUtc(date,'11:55')]]),{status:409});
    });
    await t.test('fuori turno esplicito, senza mai ignorare le assenze',async()=>{
      const originalHours=salon.settings.hours;
      salon.settings.hours=Object.fromEntries(Array.from({length:7},(_,day)=>[day,[['09:00','17:00']]]));
      const body={date:next,time:'08:00',staff_id:staff.id,customer_id:customer.id,service_ids:[basic.id]};
      await assert.rejects(req('POST','/api/admin/appointments',body),{status:409});
      const forced=await req('POST','/api/admin/appointments',{...body,force_outside_hours:true});
      assert.equal(forced.appointment.source,'staff');
      await assert.rejects(booking.assertFree(q,salon.id,staff.id,[[U.localToUtc(next,'08:10'),U.localToUtc(next,'08:30')]]),{status:409});
      const absence=await q.one(`INSERT INTO absences(tenant_id,staff_id,kind,starts_at,ends_at) VALUES($1,$2,'permesso',$3,$4) RETURNING id`,
        [salon.id,staff.id,U.localToUtc(next,'08:25'),U.localToUtc(next,'09:00')]);
      await assert.rejects(req('POST','/api/admin/appointments',{...body,time:'08:30',force_outside_hours:true,ignore_absences:true}),{status:409});
      await q.query('DELETE FROM absences WHERE id=$1',[absence.id]);
      const nextDate=U.addDays(next,1);
      await assert.rejects(req('POST','/api/admin/appointments',{...body,date:nextDate},operator),{status:409});
      const a=forced.appointment;
      await assert.rejects(req('PATCH',`/api/admin/appointments/${a.id}`,{time:'07:00',version:a.version}),{status:409});
      const moved=await req('PATCH',`/api/admin/appointments/${a.id}`,{time:'07:00',version:a.version,force_outside_hours:true});
      assert.equal(U.localParts(new Date(moved.starts_at)).time,'07:00');
      await assert.rejects(req('PATCH',`/api/admin/appointments/${a.id}`,{time:'08:00',version:moved.version,force_outside_hours:true},operator),{status:409});
      const detailed={date:nextDate,time:'06:00',force_outside_hours:true,service_rows:[
        {service_id:basic.id,staff_id:staff.id,time:'06:00',duration_min:20},
        {service_id:basic.id,staff_id:second.id,time:'06:30',duration_min:20}]};
      const multi=(await req('POST','/api/admin/appointments',detailed)).appointment;
      const block=await q.one(`INSERT INTO absences(tenant_id,staff_id,kind,starts_at,ends_at) VALUES($1,$2,'permesso',$3,$4) RETURNING id`,
        [salon.id,second.id,U.localToUtc(nextDate,'07:30'),U.localToUtc(nextDate,'08:00')]);
      await assert.rejects(req('PATCH',`/api/admin/appointments/${multi.id}`,{time:'07:00',version:multi.version,force_outside_hours:true}),{status:409});
      const unchanged=await req('GET',`/api/admin/appointments/${multi.id}`);
      assert.equal(U.localParts(new Date(unchanged.starts_at)).time,'06:00');assert.equal(unchanged.version,multi.version);
      assert.equal(U.localParts(new Date(unchanged.services[1].starts_at)).time,'06:30');
      await q.query('DELETE FROM absences WHERE id=$1',[block.id]);
      salon.settings.hours=originalHours;
    });
    await t.test('operatori vedono solo le proprie righe e non modificano un appuntamento condiviso',async()=>{
      const detail=await req('GET',`/api/admin/appointments/${appt.id}`,null,otherOperator);
      assert.equal(detail.services.length,1);assert.equal(detail.staff_id,second.id);assert.equal(detail.shared_readonly,true);
      assert.equal(detail.email,undefined);assert.equal(detail.total_cents,undefined);assert.equal(detail.services[0].price_cents,undefined);
      const baseView=await req('GET',`/api/admin/appointments/${appt.id}`,null,base);
      assert.equal(baseView.first_name,'Occupato');assert.equal(baseView.services.length,0);assert.equal(U.localParts(new Date(baseView.starts_at)).time,'11:10');
      assert.equal((await req('GET',`/api/admin/customers/${customer.id}`,null,otherOperator)).customer.email,undefined);
      for(const who of [operator,otherOperator])await assert.rejects(req('POST',`/api/admin/appointments/${appt.id}/status`,{status:'cancellato',version:appt.version},who),{status:403});
      await assert.rejects(req('POST','/api/admin/appointments',{date:next,time:'10:00',staff_id:staff.id,service_rows:rows()},operator),{status:403});
    });
    await t.test('spostamento e copia preservano scarti, durate e assegnazioni',async()=>{
      appt=await req('PATCH',`/api/admin/appointments/${appt.id}`,{date:next,time:'12:00',version:appt.version});
      assert.equal(U.localParts(new Date(appt.services[1].starts_at)).time,'13:10');assert.equal(appt.services[1].staff_id,second.id);
      const copy=await req('POST',`/api/admin/appointments/${appt.id}/rebook`,{date:U.addDays(next,1),time:'14:00',version:appt.version});
      assert.notEqual(copy.id,appt.id);assert.equal(U.localParts(new Date(copy.services[1].starts_at)).time,'15:10');assert.equal(copy.services[1].staff_id,second.id);
      await assert.rejects(req('PATCH',`/api/admin/appointments/${appt.id}`,{date:next,time:'12:30',version:appt.version-1}),{status:409});
    });
    await t.test('doppioni dal gestionale e spostamento del singolo servizio',async()=>{
      const d=U.addDays(next,3);
      const mk=time=>req('POST','/api/admin/appointments',{date:d,time,staff_id:staff.id,customer_id:customer.id,service_ids:[basic.id],force_outside_hours:true});
      const first=(await mk('10:00')).appointment,dup=(await mk('10:00')).appointment;
      assert.notEqual(first.id,dup.id);assert.equal(dup.staff_id,staff.id);
      assert.equal(U.localParts(new Date(dup.starts_at)).time,'10:00');
      // L'orario resta occupato per le prenotazioni online.
      await assert.rejects(booking.assertFree(q,salon.id,staff.id,[[U.localToUtc(d,'10:00'),U.localToUtc(d,'10:05')]]),{status:409});
      const multi=(await req('POST','/api/admin/appointments',{date:d,time:'12:00',force_outside_hours:true,service_rows:[
        {service_id:basic.id,staff_id:staff.id,time:'12:00',duration_min:20},{service_id:basic.id,staff_id:staff.id,time:'12:20',duration_min:20}]})).appointment;
      const target=multi.services[1];
      const moved=await req('PATCH',`/api/admin/appointments/${multi.id}/services/${target.id}`,{time:'10:00',staff_id:second.id,duration_min:30,version:multi.version,force_outside_hours:true});
      const row=moved.services.find(x=>x.id===target.id),other=moved.services.find(x=>x.id!==target.id);
      assert.equal(U.localParts(new Date(row.starts_at)).time,'10:00');assert.equal(U.localParts(new Date(row.ends_at)).time,'10:30');assert.equal(row.staff_id,second.id);
      assert.equal(U.localParts(new Date(other.starts_at)).time,'12:00');assert.equal(other.staff_id,staff.id);
      assert.equal(U.localParts(new Date(moved.starts_at)).time,'10:00');assert.equal(moved.services[0].id,row.id);
      await assert.rejects(req('PATCH',`/api/admin/appointments/${multi.id}/services/${target.id}`,{time:'10:03',version:moved.version,force_outside_hours:true}),{status:400});
    });
    await t.test('date, tenant e durate invalidi non salvano dati parziali',async()=>{
      const count=+(await q.one('SELECT count(*) n FROM appointments WHERE tenant_id=$1',[salon.id])).n;
      await assert.rejects(req('POST','/api/admin/appointments',{date,time:'10:00',service_rows:[{...rows()[0],duration_min:17}]}),{status:400});
      await assert.rejects(req('POST','/api/admin/appointments',{date,time:'10:00',service_rows:[{...rows()[0],duration_min:0}]}),{status:400});
      await assert.rejects(req('POST','/api/admin/appointments',{date,time:'10:03',service_rows:[{...rows()[0],time:'10:03'}]}),{status:400});
      await assert.rejects(req('POST','/api/admin/appointments',{date,time:'10:00',service_rows:[{...rows()[0],staff_id:foreignStaff.id}]}),{status:400});
      await assert.rejects(req('POST','/api/admin/appointments',{date,time:'10:00',service_rows:[{...rows()[0],service_id:foreignService.id}]}),{status:400});
      assert.equal(+(await q.one('SELECT count(*) n FROM appointments WHERE tenant_id=$1',[salon.id])).n,count);
    });
    await t.test('ricorrenze mantengono la fine e le righe; cliente nuovo salva nota e consenso esplicito',async()=>{
      const firstDate=U.addDays(next,10);
      const r=await req('POST','/api/admin/appointments',{date:firstDate,time:'10:00',service_rows:rows(),repeat:{every_weeks:2,until:U.addDays(firstDate,14)},
        customer:{first_name:'Nuovo test',phone:'+390000000001',notes:'Nota sintetica',consent_privacy:true,consent_marketing:true}});
      assert.equal(r.created,2);const c=await q.one('SELECT notes,consent_marketing FROM customers WHERE id=$1',[r.appointment.customer_id]);assert.equal(c.notes,'Nota sintetica');assert.equal(c.consent_marketing,true);
      assert.equal((await q.one('SELECT count(*)::int n FROM appointments WHERE tenant_id=$1 AND recurrence_group=$2',[salon.id,r.appointment.recurrence_group])).n,2);
    });
    await t.test('blocchi multipli atomici, conflitti e autorizzazioni anche su rimozione',async()=>{
      const result=await req('POST','/api/admin/agenda/blocks',{description:'Pausa test',slots:[{date,time:'16:00',end_time:'16:15',staff_id:staff.id},{date,time:'17:00',end_time:'17:30',staff_id:second.id}]},reception);
      assert.equal(result.blocks.length,2);
      await assert.rejects(req('POST','/api/admin/agenda/blocks',{description:'Conflitto test',slots:[{date,time:'18:00',end_time:'18:15',staff_id:staff.id},{date,time:'17:05',end_time:'17:10',staff_id:second.id}]}),{status:409});
      assert.equal((await q.one('SELECT count(*)::int n FROM absences WHERE tenant_id=$1',[salon.id])).n,2);
      await assert.rejects(req('POST','/api/admin/agenda/blocks',{description:'Vietato',slots:[{date,time:'18:00',end_time:'18:15',staff_id:staff.id}]},base),{status:403});
      await assert.rejects(req('DELETE',`/api/admin/agenda/blocks/${result.blocks[1].id}`,null,operator),{status:404});
      await req('DELETE',`/api/admin/agenda/blocks/${result.blocks[0].id}`,null,operator);
      const agenda=await req('GET','/api/admin/agenda',null,owner,{from:date,to:date});assert.ok(agenda.absences[0].is_agenda_block);
    });
    await t.test('attesa e attività rispettano tenant, date e profili',async()=>{
      await assert.rejects(req('POST','/api/admin/waitlist',{customer_id:customer.id,date_from:next,date_to:date}),{status:400});
      await assert.rejects(req('POST','/api/admin/waitlist',{customer_id:customer.id,date_from:date,service_ids:[foreignService.id]}),{status:400});
      await req('POST','/api/admin/waitlist',{customer_id:customer.id,date_from:date,service_ids:[basic.id]},reception);
      await assert.rejects(req('GET','/api/admin/waitlist',null,operator),{status:403});
      const activity=await req('GET','/api/admin/agenda/activity',null,base);assert.ok(activity.some(a=>a.id===appt.id));assert.ok(activity.every(a=>a.total_cents===undefined&&a.email===undefined));
    });
    await t.test('checkout e rimborso condiviso ricreano occupazione per entrambi, oppure annullano tutta la rettifica',async()=>{
      const date=U.todayLocal();
      const a=(await req('POST','/api/admin/appointments',{date,time:'07:00',customer_id:customer.id,service_rows:[
        {service_id:basic.id,staff_id:staff.id,time:'07:00',duration_min:20},{service_id:basic.id,staff_id:second.id,time:'07:25',duration_min:25}]})).appointment;
      await req('POST','/api/admin/cash/open',{opening:100});let sale=await req('POST','/api/admin/sales',{appointment_id:a.id});
      assert.deepEqual(sale.items.map(i=>i.staff_id),[staff.id,second.id]);
      sale=await req('POST',`/api/admin/sales/${sale.id}/close`,{payments:[{method:'contanti',amount_euro:40}],request_key:randomUUID()});
      const absence=await q.one(`INSERT INTO absences(tenant_id,staff_id,kind,starts_at,ends_at) VALUES($1,$2,'permesso',$3,$4) RETURNING id`,
        [salon.id,second.id,U.localToUtc(date,'07:25'),U.localToUtc(date,'08:00')]);
      const body={amount_euro:40,method:'contanti',reason:'Rettifica sintetica',request_key:randomUUID()};
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/refunds`,body),{status:409});
      assert.equal((await q.one('SELECT count(*)::int n FROM sale_refunds WHERE sale_id=$1',[sale.id])).n,0);
      await q.query('DELETE FROM absences WHERE id=$1',[absence.id]);
      await req('POST',`/api/admin/sales/${sale.id}/refunds`,body);
      const busy=await q.many('SELECT DISTINCT staff_id FROM busy_blocks WHERE appointment_id=$1 ORDER BY staff_id',[a.id]);
      assert.deepEqual(busy.map(b=>b.staff_id),[staff.id,second.id]);
      assert.equal((await q.one('SELECT status FROM appointments WHERE id=$1',[a.id])).status,'confermato');
    });
  }finally{Object.assign(db,saved);Object.assign(hooks,oldHooks);await queue;await client.query('ROLLBACK');client.release();await db.pool.end();}
});
