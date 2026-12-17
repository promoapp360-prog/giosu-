'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const pricing=require('../server/lib/service-pricing'),pose=require('../server/lib/processing-windows');
test('processing switch preserves ordinary services and calculates the three phases',()=>{
  const old={duration_min:45};assert.equal(pricing.timing(old),old);
  assert.equal(pricing.timing({has_processing:true,processing_start_min:20,processing_min:40,processing_after_min:45}).duration_min,105);
  assert.equal(pricing.timing({has_processing:false,duration_min:30,processing_min:40}).processing_min,0);
  assert.throws(()=>pricing.timing({has_processing:true,processing_start_min:0,processing_min:0,processing_after_min:45}),{status:400});
  assert.throws(()=>pricing.timing({has_processing:true,processing_start_min:400,processing_min:400,processing_after_min:45}),{status:400});
  assert.deepEqual(require('../server/lib/booking').buildPlan([{duration_min:105,processing_start_min:20,processing_min:40}]).blocks,[[0,20],[60,105]]);
});
test('unset operator prices never become a free service, while explicit zero is preserved',()=>{
  const s={price_cents:0,operator_pricing_only:true,operator_prices:[{staff_id:1,price_cents:100},{staff_id:2,price_cents:500},{staff_id:3,price_cents:0}]};
  assert.equal(pricing.price(s,1),100);assert.equal(pricing.price(s,2),500);assert.equal(pricing.price(s,4),null);assert.equal(pricing.price(s,3),0);
  const dto=require('../server/lib/appointment-policy').catalog({role:'individuale'},s);
  assert.equal(dto.price_cents,undefined);assert.equal(dto.operator_prices,undefined);assert.deepEqual(dto.operator_price_staff_ids,[1,2,3]);
});
test('a service starting in processing must finish before work resumes, even with its own processing',()=>{
  const spans=[{starts_at:'2030-01-01T10:20:00Z',ends_at:'2030-01-01T11:00:00Z'}];
  assert.equal(pose.fits('2030-01-01T10:25:00Z','2030-01-01T10:55:00Z',spans),true);
  assert.equal(pose.fits('2030-01-01T10:25:00Z','2030-01-01T11:10:00Z',spans),false);
  assert.equal(pose.fits('2030-01-01T11:00:00Z','2030-01-01T11:30:00Z',spans),true);
  assert.deepEqual(pose.subtract(20,60,[[25,55]]),[[20,25],[55,60]]);
});
test('catalog, processing, prices and historical appointments stay isolated and transactional',{
  skip:process.env.RUN_WAITLIST_DB_TEST!=='1',
},async()=>{
  const db=require('../server/lib/db'),U=require('../server/lib/util'),B=require('../server/lib/booking'),{hydrate}=require('../server/lib/tenant');
  const {Readable}=require('node:stream'),{randomUUID}=require('node:crypto'),{Router}=require('../server/lib/http');
  const client=await db.pool.connect(),original={query:db.query,one:db.one,many:db.many,tx:db.tx};
  const q={query:(s,p)=>client.query(s,p),one:async(s,p)=>(await client.query(s,p)).rows[0]||null,many:async(s,p)=>(await client.query(s,p)).rows};
  let serial=0;await client.query('BEGIN');
  try{
    Object.assign(db,q,{tx:async fn=>{const sp=`service_test_${++serial}`;await q.query(`SAVEPOINT ${sp}`);try{const result=await fn(q);await q.query(`RELEASE SAVEPOINT ${sp}`);return result;}catch(e){await q.query(`ROLLBACK TO SAVEPOINT ${sp}`);await q.query(`RELEASE SAVEPOINT ${sp}`);throw e;}}});
    const tenant=hydrate(await q.one('INSERT INTO tenants(slug,name,settings) VALUES($1,$2,$3) RETURNING *',
      [`service-test-${randomUUID()}`,'Verifica servizi',{hours:Object.fromEntries(Array.from({length:7},(_,i)=>[i,[['08:30','19:00']]])),booking:{slot_step_min:5,min_notice_min:0,max_advance_days:90}}]));
    const staff=[];for(const name of ['Operatore A','Operatore B','Operatore C','Operatore D'])staff.push(await q.one('INSERT INTO staff(tenant_id,name) VALUES($1,$2) RETURNING *',[tenant.id,name]));
    const make=(name,duration,ps=0,pm=0)=>q.one('INSERT INTO services(tenant_id,audience,name,price_cents,duration_min,processing_start_min,processing_min) VALUES($1,$2,$3,1000,$4,$5,$6) RETURNING *',[tenant.id,'donna',name,duration,ps,pm]);
    const color=await make('Colore prova posa',105,20,40),short=await make('Servizio prova trenta',30),long=await make('Servizio prova quarantacinque',45),otherPose=await make('Altra posa prova',105,5,90);
    const date=(()=>{let d=U.addDays(U.todayLocal(),14);while(U.weekdayOf(d)!==5)d=U.addDays(d,1);return d;})();
    const create=(service,time,extra={})=>B.createAppointment({tenant,date,time,staffId:staff[0].id,serviceIds:[service.id],client:q,...extra});
    const parent=await create(color,'10:00');
    const av=await B.availability(tenant,{date,serviceIds:[short.id],staffId:staff[0].id,publicMode:true},q);
    assert(av.slots.some(s=>s.time==='10:25'));
    for(const service of [long,otherPose]){
      const av=await B.availability(tenant,{date,serviceIds:[service.id],staffId:staff[0].id,publicMode:true},q);
      assert(!av.slots.some(s=>s.time==='10:25'));
      await assert.rejects(()=>create(service,'10:25',{publicMode:true}),{status:409});
    }
    const publicShort=await create(short,'10:25',{publicMode:true});assert.equal(publicShort.source,'online');
    const later=await create(long,'15:00');
    await assert.rejects(()=>B.rescheduleAppointment(tenant,later.id,{date,time:'10:25',staffId:staff[0].id,version:later.version,publicMode:true}),{status:409});
    const router=new Router();require('../server/routes/admin-core')(router);require('../server/routes/admin-agenda')(router);require('../server/routes/service-options')(router);
    async function request(method,path,body,user={role:'admin'},query={}){
      const match=router.match(method,path),req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
      Object.assign(req,{tenant,user,params:match.params,query,ip:'service-test',headers:{}});return match.handlers[0](req,{});
    }
    const agenda=await request('GET','/api/admin/agenda',null,undefined,{from:date,to:date});
    assert.deepEqual(agenda.processing_windows.filter(w=>w.appointment_id===parent.id).map(w=>[U.localParts(new Date(w.starts_at)).time,U.localParts(new Date(w.ends_at)).time]),[['10:20','10:25'],['10:55','11:00']]);
    const legacy=await make('Riflessante',90,20,40),legacyAppt=await create(legacy,'13:00');
    await q.query('UPDATE appointment_services SET processing_start_snapshot=NULL,processing_snapshot=NULL,buffer_snapshot=NULL WHERE appointment_id=$1',[legacyAppt.id]);
    const before=await q.one('SELECT * FROM appointment_services WHERE appointment_id=$1',[legacyAppt.id]);
    const busyBefore=await q.many('SELECT * FROM busy_blocks WHERE appointment_id=$1 ORDER BY id',[legacyAppt.id]);
    const after=await q.one('SELECT * FROM appointment_services WHERE appointment_id=$1',[legacyAppt.id]);assert.deepEqual(after,before);
    assert.deepEqual(await q.many('SELECT * FROM busy_blocks WHERE appointment_id=$1 ORDER BY id',[legacyAppt.id]),busyBefore);
    await request('PUT',`/api/admin/r/services/${legacy.id}`,{has_processing:true,processing_start_min:5,processing_min:10,processing_after_min:5});
    const preserved=(await B.snapshotItems(q,tenant.id,legacyAppt.id))[0];assert.equal(preserved.processing_start_min,20);assert.equal(preserved.processing_min,40);
    assert.deepEqual(await q.one('SELECT * FROM appointment_services WHERE appointment_id=$1',[legacyAppt.id]),before);
    const moved=await B.rescheduleAppointment(tenant,legacyAppt.id,{date:U.addDays(date,7),time:'13:00',version:legacyAppt.version});
    assert.equal((new Date(moved.ends_at)-new Date(moved.starts_at))/60000,90);
    // Verifica prezzi solo per operatore su servizio dedicato
    const customOp=await q.one('INSERT INTO services(tenant_id,audience,name,price_cents,duration_min,operator_pricing_only) VALUES($1,$2,$3,0,75,true) RETURNING *',[tenant.id,'donna','Servizio prezzi operatore']);
    await request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{operator_pricing_only:true,prices:[{staff_id:staff[0].id,price_euros:'1'},{staff_id:staff[2].id,price_euros:'5'}]});
    const ka=await create(customOp,'16:00');assert.equal(ka.total_cents,100);
    const kg=await create(customOp,'16:00',{staffId:staff[2].id});assert.equal(kg.total_cents,500);
    await assert.rejects(()=>create(customOp,'16:00',{staffId:staff[1].id}),{status:400});
    await assert.rejects(()=>create(customOp,'16:00',{staffId:null,publicMode:true}),{status:400});
    const customAvail=await B.availability(tenant,{date,staffId:staff[2].id,serviceIds:[customOp.id]},q);assert.equal(customAvail.plan.price_cents,500);
    await request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{prices:[{staff_id:staff[1].id,price_euros:'42'}]});
    const km=await create(customOp,'16:00',{staffId:staff[1].id});assert.equal(km.total_cents,4200);
    assert.equal((await q.one('SELECT total_cents FROM appointments WHERE id=$1',[ka.id])).total_cents,100);
    await assert.rejects(()=>request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{operator_pricing_only:false,prices:[]}),{status:400});
    await assert.rejects(()=>request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{operator_pricing_only:'false',prices:[]}),{status:400});
    await assert.rejects(()=>request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{operator_pricing_only:false,standard_price_euros:'   ',prices:[]}),{status:400});
    const parallel=await create(customOp,'17:30',{serviceRows:[{service_id:customOp.id,staff_id:staff[0].id,time:'17:30',duration_min:75},{service_id:customOp.id,staff_id:staff[2].id,time:'17:30',duration_min:75}]});assert.equal(parallel.total_cents,600);
    await assert.rejects(()=>request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{prices:[]},{role:'reception'}),{status:403});
    const foreign=await q.one('INSERT INTO tenants(slug,name) VALUES($1,$2) RETURNING id',[`foreign-${randomUUID()}`,'Altro salone isolato']);
    const foreignStaff=await q.one('INSERT INTO staff(tenant_id,name) VALUES($1,$2) RETURNING id',[foreign.id,'Operatore altro salone']);
    await assert.rejects(()=>request('PUT',`/api/admin/services/${customOp.id}/operator-prices`,{prices:[{staff_id:foreignStaff.id,price_euros:10}]}),{status:400});
    const sale=await q.one('INSERT INTO sales(tenant_id,status) VALUES($1,$2) RETURNING *',[tenant.id,'aperta']);
    const cash=require('../server/lib/checkout');
    await assert.rejects(()=>cash.addItem(q,tenant,sale,{kind:'servizio',ref_id:customOp.id}),{status:400});
    const row=await cash.addItem(q,tenant,sale,{kind:'servizio',ref_id:customOp.id,staff_id:staff[2].id});assert.equal(row.unit_cents,500);
  }finally{Object.assign(db,original);await client.query('ROLLBACK');client.release();await db.pool.end();}
});
