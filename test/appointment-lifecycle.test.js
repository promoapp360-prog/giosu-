'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const U=require('../server/lib/util'),policy=require('../server/lib/appointment-policy');
const {pdf}=require('../server/lib/document-pdf');

test('definitività, limiti di data e dati visibili per ruolo',()=>{
  const a={id:1,staff_id:8,status:'completato',starts_at:U.localToUtc(U.todayLocal(),'10:00'),email:'private@example.invalid',total_cents:1000,
    manage_token:'private',is_paid:true,services:[{name:'Taglio',price_cents:1000}]};
  assert.throws(()=>policy.assertTransition(a,'confermato'),{status:409});
  assert.throws(()=>policy.assertTransition({...a,status:'confermato'},'completato'),{status:400});
  assert.throws(()=>policy.assertTransition({...a,status:'confermato',starts_at:U.localToUtc(U.addDays(U.todayLocal(),1),'10:00')},'assente'),{status:400});
  assert.throws(()=>policy.assertCheckout({...a,status:'confermato',starts_at:U.localToUtc(U.addDays(U.todayLocal(),2),'10:00')}),{status:400});
  assert.equal(policy.appointment({role:'operator'},a).services[0].price_cents,undefined);
  assert.equal(policy.appointment({role:'operator'},a).email,undefined);
  assert.equal(policy.appointment({role:'operator'},a).is_paid,undefined);
  assert.equal(policy.appointment({role:'base'},a).first_name,'Occupato');
  assert.throws(()=>policy.assertScope({role:'operator',staff_id:9},a,true),{status:404});
  assert.throws(()=>policy.assertScope({role:'base',staff_id:8},a,true),{status:403});
});

test('PDF multipagina valido con accenti ed euro, senza generatore esterno',()=>{
  const data=pdf(['Preventivo · quantità · città · €',...Array.from({length:105},(_,i)=>`Servizio ${i+1}`)]);
  assert.equal(data.subarray(0,8).toString(),'%PDF-1.4');
  const {spawnSync}=require('node:child_process');
  const result=spawnSync('pdfinfo',['-'],{input:data,encoding:'utf8'});
  if(result.error?.code!=='ENOENT'){assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/Pages:\s+3/);}
  const text=data.toString('latin1'),xref=+text.match(/startxref\n(\d+)/)[1];
  assert.equal(text.slice(xref,xref+4),'xref');
});

test('percorsi 1B, ruoli, cassa e documenti: solo tenant sintetico e ROLLBACK', {
  skip:process.env.RUN_WAITLIST_DB_TEST!=='1',
},async t=>{
  const db=require('../server/lib/db'),auth=require('../server/lib/auth'),{hydrate}=require('../server/lib/tenant'),{Router}=require('../server/lib/http');
  const booking=require('../server/lib/booking'),hooks=require('../server/lib/hooks'),notifications=require('../server/lib/notifications');
  const client=await db.pool.connect(),saved={query:db.query,one:db.one,many:db.many,tx:db.tx};
  const originalHooks={...hooks},originalProviders=notifications.providers;
  let sqlQueue=Promise.resolve();
  const query=(s,p)=>{const next=sqlQueue.then(()=>client.query(s,p));sqlQueue=next.catch(()=>{});return next;};
  const q={query,one:async(s,p)=>(await query(s,p)).rows[0]||null,many:async(s,p)=>(await query(s,p)).rows};
  let txNo=0;
  await client.query('BEGIN');
  try{
    Object.assign(db,q,{tx:async fn=>{
      const sp=`lifecycle_${++txNo}`;await query(`SAVEPOINT ${sp}`);
      try{const result=await fn(q);await query(`RELEASE SAVEPOINT ${sp}`);return result;}
      catch(e){await query(`ROLLBACK TO SAVEPOINT ${sp}`);await query(`RELEASE SAVEPOINT ${sp}`);throw e;}
    }});
    for(const name of ['onCreated','onRescheduled','onStatus','changed'])hooks[name]=()=>{};
    notifications.providers=()=>({email:null,whatsapp:null});
    const hours=Object.fromEntries(Array.from({length:7},(_,i)=>[i,[['00:00','23:59']]]));
    const salon=hydrate(await q.one('INSERT INTO tenants(slug,name,settings) VALUES($1,$2,$3) RETURNING *',
      [`lifecycle-${randomUUID()}`,'Verifica isolata',{hours,booking:{min_notice_min:0},notifications:{email_enabled:false,whatsapp_enabled:false}}]));
    const foreign=hydrate(await q.one('INSERT INTO tenants(slug,name) VALUES($1,$2) RETURNING *',[`foreign-${randomUUID()}`,'Altro test isolato']));
    const staff=await q.one('INSERT INTO staff(tenant_id,name) VALUES($1,$2) RETURNING *',[salon.id,'Operatore uno']);
    const other=await q.one('INSERT INTO staff(tenant_id,name) VALUES($1,$2) RETURNING *',[salon.id,'Operatore due']);
    const user=await q.one(`INSERT INTO users(tenant_id,username,password_hash,role,staff_id) VALUES($1,'test-owner','test-only-not-a-password','admin',$2) RETURNING *`,[salon.id,staff.id]);
    const operator={...user,role:'operator'},base={...user,role:'base'},reception={...user,role:'receptionist'},manager={...user,role:'manager'};
    const customer=await q.one(`INSERT INTO customers(tenant_id,first_name,last_name,phone,phone_norm,email) VALUES($1,'Cliente','Sintetico','+390000000000','+390000000000','nobody@example.invalid') RETURNING *`,[salon.id]);
    const svc=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min) VALUES($1,'donna','Taglio test',2000,30) RETURNING *`,[salon.id]);
    const posa=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min,processing_start_min,processing_min,buffer_min)
      VALUES($1,'donna','Colore test',3000,60,15,30,10) RETURNING *`,[salon.id]);
    const router=new Router();for(const file of ['admin-agenda','admin-cash','admin-documents','admin-core','admin-clients','admin-reports'])require(`../server/routes/${file}`)(router);
    async function req(method,path,body,actor=user,query={},tenant=salon,res={}){
      const match=router.match(method,path);assert.ok(match,`${method} ${path}`);
      const request=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
      Object.assign(request,{tenant,user:actor,query,params:match.params,ip:'isolated-check',headers:{host:'test.invalid'},socket:{}});
      return match.handlers[0](request,res);
    }
    const date=U.todayLocal();
    async function book(time='09:00',extra={}){return booking.createAppointment({tenant:salon,date,time,serviceIds:[svc.id],staffId:staff.id,customerId:customer.id,userId:user.id,publicMode:false,...extra});}
    let a=await book();await book('09:00',{staffId:other.id});
    await t.test('Base/Individuale: scope e redazione di agenda, dettagli, catalogo e clienti',async()=>{
      const d=await req('GET','/api/admin/agenda',null,base,{from:date,to:date});
      assert.equal(d.appointments.length,1);assert.equal(d.staff.length,1);
      assert.equal(d.appointments[0].customer_id,undefined);assert.equal(d.appointments[0].phone,undefined);
      assert.ok(!JSON.stringify(d).includes('nobody@example.invalid'));
      const detail=await req('GET',`/api/admin/appointments/${a.id}`,null,operator);
      assert.equal(detail.email,undefined);assert.equal(detail.total_cents,undefined);assert.equal(detail.manage_token,undefined);
      await q.query(`UPDATE customers SET preferences='Preferisce il pomeriggio',notes='Sensibilità sintetica' WHERE id=$1`,[customer.id]);
      const ownerDetail=await req('GET',`/api/admin/appointments/${a.id}`,null,user);
      assert.equal(ownerDetail.customer_profile_preferences,'Preferisce il pomeriggio');
      assert.equal(ownerDetail.customer_profile_notes,'Sensibilità sintetica');
      const operatorDetail=await req('GET',`/api/admin/appointments/${a.id}`,null,operator);
      assert.equal(operatorDetail.customer_profile_preferences,undefined);assert.equal(operatorDetail.customer_profile_notes,undefined);
      const match=await req('GET','/api/admin/customers/match-phone',null,user,{phone:'00 39 000 000 0000'});
      assert.equal(match.customer.id,customer.id);
      const scopedMatch=await req('GET','/api/admin/customers/match-phone',null,operator,{phone:'+390000000000'});
      assert.equal(scopedMatch.customer.id,customer.id);
      const beforeCustomers=(await q.one('SELECT count(*)::int n FROM customers WHERE tenant_id=$1',[salon.id])).n;
      await assert.rejects(req('POST','/api/admin/customers',{first_name:'Doppia',phone:'+390000000000'},user),{status:409});
      await assert.rejects(req('POST','/api/admin/appointments',{date:U.addDays(date,3),time:'13:00',staff_id:staff.id,service_ids:[svc.id],
        customer:{first_name:'Doppia',phone:'+390000000000'}},user),{status:409});
      const duplicateTarget=await q.one(`INSERT INTO customers(tenant_id,first_name,phone,phone_norm) VALUES($1,'Seconda scheda','+390000000001','+390000000001') RETURNING id`,[salon.id]);
      await assert.rejects(req('PUT',`/api/admin/customers/${duplicateTarget.id}`,{first_name:'Seconda scheda',phone:'+390000000000'},user),{status:409});
      assert.equal((await q.one('SELECT count(*)::int n FROM customers WHERE tenant_id=$1',[salon.id])).n,beforeCustomers+1);
      const cats=await req('GET','/api/admin/r/services',null,operator);assert.equal(cats[0].price_cents,undefined);
      const customers=await req('GET','/api/admin/customers',null,operator);assert.equal(customers.rows[0].email,undefined);
      const c=await req('GET',`/api/admin/customers/${customer.id}`,null,operator);assert.equal(c.customer.points,undefined);
      const outside=await q.one('SELECT id FROM appointments WHERE tenant_id=$1 AND staff_id=$2',[salon.id,other.id]);
      await assert.rejects(req('GET',`/api/admin/appointments/${outside.id}`,null,operator),{status:404});
      await assert.rejects(req('GET',`/api/admin/appointments/${a.id}`,null,user,{},foreign),{status:404});
      await assert.rejects(req('PATCH',`/api/admin/appointments/${a.id}`,{staff_id:other.id},operator),{status:403});
      await assert.rejects(req('POST','/api/admin/appointments',{},base),{status:403});
      for(const path of ['/api/admin/cash/session','/api/admin/reports','/api/admin/settings','/api/admin/waitlist'])
        await assert.rejects(req('GET',path,null,operator),{status:403});
      await assert.rejects(req('GET','/api/admin/reports',null,reception),{status:403});
      await assert.rejects(req('GET','/api/admin/sales',null,reception,{from:U.addDays(date,-1)}),{status:403});
      assert.equal(auth.can(manager,'users.manage'),true);
    });
    await t.test('no-show oggi/passato, limite Completa e divieto di pagamento via stato',async()=>{
      const future=await book('10:00',{date:U.addDays(date,2)});
      await assert.rejects(req('POST',`/api/admin/appointments/${future.id}/status`,{status:'assente',version:future.version}),{status:400});
      await assert.rejects(req('POST','/api/admin/sales',{appointment_id:future.id}),{status:400});
      await assert.rejects(req('POST',`/api/admin/appointments/${a.id}/status`,{status:'completato',version:a.version}),{status:400});
    });
    await t.test('uscita registrata una volta sola senza completare o incassare',async()=>{
      await q.query(`UPDATE appointments SET status='in_lavorazione',starts_at=$2,ends_at=$3 WHERE id=$1`,
        [a.id,U.localToUtc(date,'00:00'),U.localToUtc(date,'00:30')]);
      const otherOperator={...user,role:'operator',staff_id:other.id};
      await assert.rejects(req('POST',`/api/admin/appointments/${a.id}/departure`,{},otherOperator),{status:404});
      await assert.rejects(req('POST',`/api/admin/appointments/${a.id}/departure`,{},base),{status:403});
      const departure=await req('POST',`/api/admin/appointments/${a.id}/departure`,{},operator);
      assert.ok(departure.customer_departed_at);assert.equal(departure.status,'in_lavorazione');
      const repeated=await req('POST',`/api/admin/appointments/${a.id}/departure`,{},user);
      assert.equal(repeated.departure_already_recorded,true);assert.equal(repeated.status,'in_lavorazione');
      await assert.rejects(req('POST',`/api/admin/appointments/${a.id}/status`,{status:'confermato',version:repeated.version},user),{status:409});
      await assert.rejects(req('PATCH',`/api/admin/appointments/${a.id}`,{time:'11:00',version:repeated.version},user),{status:409});
      assert.equal((await q.one(`SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action='customer_departure' AND entity_id=$2`,[salon.id,String(a.id)])).n,1);
      assert.equal((await q.one(`SELECT count(*)::int n FROM sales WHERE appointment_id=$1`,[a.id])).n,0);
      const dashboard=await req('GET','/api/admin/dashboard',null,user,{from:date,to:date});
      assert.equal(dashboard.period.departures,1);
    });
    let sale;
    await t.test('pagamento misto, completamento immutabile e nota aggiuntiva',async()=>{
      await req('POST','/api/admin/cash/open',{opening:100});
      sale=await req('POST','/api/admin/sales',{appointment_id:a.id});
      sale=await req('POST',`/api/admin/sales/${sale.id}/close`,{payments:[{method:'contanti',amount_euro:10},{method:'carta',amount_euro:10}]});
      a=await req('GET',`/api/admin/appointments/${a.id}`);
      assert.equal(a.status,'completato');assert.equal(a.is_paid,true);
      await assert.rejects(req('PATCH',`/api/admin/appointments/${a.id}`,{date,time:'11:00',version:a.version}),e=>[400,409].includes(e.status));
      await assert.rejects(req('POST',`/api/admin/appointments/${a.id}/status`,{status:'assente',version:a.version}),{status:409});
      a=await req('POST',`/api/admin/appointments/${a.id}/notes`,{text:'Nota dopo incasso',version:a.version});
      assert.match(a.internal_notes,/Nota dopo incasso/);
      await assert.rejects(req('PATCH',`/api/admin/appointments/${a.id}`,{internal_notes:'Sovrascrittura',version:a.version}),{status:409});
    });
    await t.test('rimborso parziale/totale, idempotenza e quadratura mista',async()=>{
      const first={amount_euro:5,method:'contanti',reason:'Rettifica parziale test',request_key:randomUUID()};
      await req('POST',`/api/admin/sales/${sale.id}/refunds`,first);
      const again=await req('POST',`/api/admin/sales/${sale.id}/refunds`,first);assert.equal(again.replayed,true);
      assert.equal((await q.one('SELECT count(*)::int n FROM sale_refunds WHERE sale_id=$1',[sale.id])).n,1);
      assert.equal((await req('GET',`/api/admin/appointments/${a.id}`)).status,'completato');
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/refunds`,{...first,amount_euro:30,request_key:randomUUID()}),{status:400});
      await req('POST',`/api/admin/sales/${sale.id}/refunds`,{amount_euro:15,method:'carta',reason:'Residuo test',request_key:randomUUID()});
      a=await req('GET',`/api/admin/appointments/${a.id}`);assert.equal(a.status,'confermato');assert.equal(a.is_paid,false);
      const close=await req('POST','/api/admin/cash/close',{counted:105});assert.equal(close.difference_cents,0);
      assert.equal((await q.one('SELECT sum(amount_cents)::int n FROM payments WHERE sale_id=$1',[sale.id])).n,2000);
    });
    await t.test('Non presentato con incasso storico: parziale definitivo, totale riapre, cassa attuale',async()=>{
      const noShow=await book('11:00');
      await q.query(`UPDATE appointments SET status='assente' WHERE id=$1`,[noShow.id]);await q.query('DELETE FROM busy_blocks WHERE appointment_id=$1',[noShow.id]);
      const old=await q.one(`INSERT INTO cash_sessions(tenant_id,opened_by,closed_by,opened_at,closed_at,opening_cents,expected_cents,counted_cents)
        VALUES($1,$2,$2,now()-interval '1 day',now()-interval '1 day',0,1337,1337) RETURNING *`,[salon.id,user.id]);
      const s=await q.one(`INSERT INTO sales(tenant_id,customer_id,appointment_id,cash_session_id,status,total_cents,subtotal_cents,user_id,closed_at)
        VALUES($1,$2,$3,$4,'chiusa',2000,2000,$5,now()-interval '1 day') RETURNING *`,[salon.id,customer.id,noShow.id,old.id,user.id]);
      await q.query(`INSERT INTO payments(tenant_id,sale_id,method,amount_cents) VALUES($1,$2,'contanti',2000)`,[salon.id,s.id]);
      await req('POST','/api/admin/cash/open',{opening:50});
      await assert.rejects(req('GET',`/api/admin/sales/${s.id}`,null,reception),{status:403});
      await req('POST',`/api/admin/sales/${s.id}/refunds`,{amount_euro:5,method:'carta',reason:'Parziale storico',request_key:randomUUID()});
      assert.equal((await req('GET',`/api/admin/appointments/${noShow.id}`)).status,'assente');
      await assert.rejects(req('POST',`/api/admin/appointments/${noShow.id}/status`,{status:'confermato'}),{status:409});
      await req('POST',`/api/admin/sales/${s.id}/refunds`,{amount_euro:15,method:'contanti',reason:'Saldo storico',request_key:randomUUID()});
      const back=await req('GET',`/api/admin/appointments/${noShow.id}`);assert.equal(back.status,'confermato');assert.equal(back.is_paid,false);
      assert.equal((await q.one('SELECT expected_cents FROM cash_sessions WHERE id=$1',[old.id])).expected_cents,1337);
      const close=await req('POST','/api/admin/cash/close',{counted:35});assert.equal(close.difference_cents,0);
    });
    await t.test('dashboard e report rilevano il rimborso nel giorno corrente, non sulla chiusura passata',async()=>{
      const report=await req('GET','/api/admin/reports',null,user,{from:date,to:date});
      assert.equal(report.totals.revenue,2000);assert.equal(report.totals.refunds_cents,4000);
      assert.equal(report.totals.collected_cents,-2000);assert.equal(report.net_cents,-2000);
      assert.equal(report.by_day[0].v,-2000);
      const dashboard=await req('GET','/api/admin/dashboard',null,user,{from:date,to:date});
      assert.equal(dashboard.finance.today,-2000);
      const limited=await req('GET','/api/admin/dashboard',null,reception,{from:date,to:date});
      assert.equal(limited.finance,null);assert.ok(limited.top_services.every(s=>s.value===undefined));
    });
    await t.test('ripristino in conflitto: nessun rimborso, gift card o stato parziale',async()=>{
      const blocked=await book('12:00');
      await q.query(`UPDATE appointments SET status='assente' WHERE id=$1`,[blocked.id]);await q.query('DELETE FROM busy_blocks WHERE appointment_id=$1',[blocked.id]);
      // Un altro appuntamento non blocca più il ripristino (doppioni consentiti dal gestionale): il conflitto vero resta un'assenza.
      await q.query(`INSERT INTO absences(tenant_id,staff_id,kind,starts_at,ends_at) VALUES($1,$2,'permesso',$3,$4)`,[salon.id,staff.id,U.localToUtc(date,'12:00'),U.localToUtc(date,'12:05')]);
      const s=await q.one(`INSERT INTO sales(tenant_id,appointment_id,status,total_cents,user_id,closed_at) VALUES($1,$2,'chiusa',2000,$3,now()) RETURNING *`,[salon.id,blocked.id,user.id]);
      await req('POST','/api/admin/cash/open',{opening:0});
      const count=(await q.one('SELECT count(*)::int n FROM gift_cards WHERE tenant_id=$1',[salon.id])).n;
      await assert.rejects(req('POST',`/api/admin/sales/${s.id}/refunds`,{amount_euro:20,method:'giftcard',reason:'Conflitto test',request_key:randomUUID()}),{status:409});
      assert.equal((await q.one('SELECT count(*)::int n FROM sale_refunds WHERE sale_id=$1',[s.id])).n,0);
      assert.equal((await q.one('SELECT count(*)::int n FROM gift_cards WHERE tenant_id=$1',[salon.id])).n,count);
      assert.equal((await req('GET',`/api/admin/appointments/${blocked.id}`)).status,'assente');
    });
    await t.test('posa, buffer, versioni e lock del database',async()=>{
      const p=await book('14:00',{serviceIds:[posa.id]});
      await book('14:20',{serviceIds:[svc.id],time:'14:15',staffId:other.id});
      const short=await q.one(`INSERT INTO services(tenant_id,audience,name,duration_min) VALUES($1,'donna','Breve',10) RETURNING *`,[salon.id]);
      await book('14:20',{serviceIds:[short.id]});
      await assert.rejects(booking.assertFree(q,salon.id,staff.id,[[U.localToUtc(date,'15:05'),U.localToUtc(date,'15:15')]]),{status:409});
      await assert.rejects(req('PATCH',`/api/admin/appointments/${p.id}`,{time:'16:00',version:999}),{status:409});
      const second=await db.pool.connect();
      try{await second.query('BEGIN');const lock=await second.query('SELECT pg_try_advisory_xact_lock(7301,$1) ok',[staff.id]);assert.equal(lock.rows[0].ok,false);}
      finally{await second.query('ROLLBACK');second.release();}
    });
    await t.test('rimborso con gift card, scorte, punti e pacchetto venduto: nessuna duplicazione',async()=>{
      salon.settings.loyalty.enabled=true;salon.settings.loyalty.points_per_euro=1;
      await q.query('UPDATE customers SET points=100 WHERE id=$1',[customer.id]);
      const product=await q.one(`INSERT INTO products(tenant_id,name,stock,price_cents,cost_cents) VALUES($1,'Prodotto test',5,1000,200) RETURNING *`,[salon.id]);
      const pack=await q.one(`INSERT INTO packages(tenant_id,name,sessions,price_cents) VALUES($1,'Pacchetto test',3,5000) RETURNING *`,[salon.id]);
      const gift=await q.one(`INSERT INTO gift_cards(tenant_id,code,initial_cents,balance_cents) VALUES($1,$2,2000,2000) RETURNING *`,[salon.id,U.giftCode()]);
      const appointment=await book('16:00');
      let s=await req('POST','/api/admin/sales',{appointment_id:appointment.id});
      s=await req('POST',`/api/admin/sales/${s.id}/items`,{kind:'prodotto',ref_id:product.id,qty:2});
      s=await req('POST',`/api/admin/sales/${s.id}/items`,{kind:'pacchetto',ref_id:pack.id,qty:1});
      assert.equal(s.total_cents,9000);
      await req('POST',`/api/admin/sales/${s.id}/close`,{payments:[{method:'contanti',amount_euro:70},{method:'giftcard',amount_euro:20,ref:gift.code}]});
      assert.equal((await q.one('SELECT stock FROM products WHERE id=$1',[product.id])).stock,3);
      assert.equal((await q.one('SELECT balance_cents FROM gift_cards WHERE id=$1',[gift.id])).balance_cents,0);
      const body={amount_euro:5,method:'giftcard',gift_code:gift.code,reason:'Credito parziale test',request_key:randomUUID()};
      await req('POST',`/api/admin/sales/${s.id}/refunds`,body);
      await req('POST',`/api/admin/sales/${s.id}/refunds`,body);
      assert.equal((await q.one('SELECT balance_cents FROM gift_cards WHERE id=$1',[gift.id])).balance_cents,500);
      await req('POST',`/api/admin/sales/${s.id}/refunds`,{amount_euro:85,method:'carta',reason:'Residuo con reso test',request_key:randomUUID()});
      assert.equal((await q.one('SELECT stock FROM products WHERE id=$1',[product.id])).stock,5);
      assert.equal((await q.one('SELECT points FROM customers WHERE id=$1',[customer.id])).points,100);
      const purchased=await q.one('SELECT * FROM customer_packages WHERE tenant_id=$1 AND sale_id=$2',[salon.id,s.id]);
      assert.ok(purchased);assert.ok(purchased.expires_on<date);
      // La gift card di pagamento NON viene accreditata una seconda volta oltre al metodo di rimborso scelto.
      assert.equal((await q.one('SELECT balance_cents FROM gift_cards WHERE id=$1',[gift.id])).balance_cents,500);
      assert.equal((await q.one('SELECT count(*)::int n FROM sale_refunds WHERE sale_id=$1',[s.id])).n,2);
    });
    await t.test('copia indipendente, prossimo servizio e annullamento serie conservativo',async()=>{
      const source=await book('18:00');
      let copy=await req('POST',`/api/admin/appointments/${source.id}/rebook`,{date:U.addDays(date,1),time:'18:00',staff_id:staff.id});
      assert.notEqual(copy.id,source.id);assert.equal(copy.status,'confermato');assert.equal(copy.is_paid,false);
      const end=copy.ends_at;
      copy=await req('POST',`/api/admin/appointments/${copy.id}/services`,{service_id:svc.id,version:copy.version});
      assert.equal(new Date(copy.services[1].starts_at).toISOString(),new Date(end).toISOString());
      const group=randomUUID(),one=await book('10:00',{date:U.addDays(date,10),recurrenceGroup:group}),two=await book('10:00',{date:U.addDays(date,17),recurrenceGroup:group}),three=await book('10:00',{date:U.addDays(date,24),recurrenceGroup:group});
      const result=await req('POST',`/api/admin/appointments/${two.id}/status`,{status:'cancellato',scope:'future',version:two.version,notify:false});
      assert.equal(result.cancelled_count,2);assert.equal((await req('GET',`/api/admin/appointments/${one.id}`)).status,'confermato');
      assert.equal((await req('GET',`/api/admin/appointments/${three.id}`)).status,'cancellato');
      const day=U.addDays(date,17),grid=await req('GET','/api/admin/agenda',null,user,{from:day,to:day});assert.equal(grid.appointments.length,0);
      assert.equal((await q.one('SELECT count(*)::int n FROM appointments WHERE recurrence_group=$1',[group])).n,3);
    });
    await t.test('preventivi: progressivo per salone, righe, PDF e annullamento conservativo',async()=>{
      const create={rows:[{name:'Taglio test',qty:1,unit_euro:20}],discount_euro:3};
      const first=await req('POST',`/api/admin/appointments/${a.id}/quotes`,create),second=await req('POST',`/api/admin/appointments/${a.id}/quotes`,create);
      assert.equal(second.sequence_number,first.sequence_number+1);assert.equal(first.total_cents,1700);
      let binary,headers;await req('GET',`/api/admin/quotes/${first.id}/pdf`,null,user,{},salon,{writeHead:(_,h)=>{headers=h;},end:b=>{binary=b;}});
      assert.equal(headers['Content-Type'],'application/pdf');assert.equal(binary.subarray(0,4).toString(),'%PDF');
      await assert.rejects(req('POST',`/api/admin/quotes/${first.id}/email`,{}),{status:503});
      await req('POST',`/api/admin/quotes/${first.id}/cancel`,{});assert.equal((await q.one('SELECT status FROM appointment_quotes WHERE id=$1',[first.id])).status,'annullato');
      await assert.rejects(req('GET',`/api/admin/quotes/${first.id}/pdf`,null,user,{},foreign),{status:404});
      assert.equal((await q.one('SELECT count(*)::int n FROM notification_log WHERE tenant_id=$1',[salon.id])).n,0);
    });
  }finally{
    Object.assign(db,saved);Object.assign(hooks,originalHooks);notifications.providers=originalProviders;
    await sqlQueue;await client.query('ROLLBACK');client.release();await db.pool.end();
  }
});
