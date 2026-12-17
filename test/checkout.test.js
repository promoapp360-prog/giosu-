'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Readable}=require('node:stream');
const C=require('../server/lib/checkout'),U=require('../server/lib/util');
test('calcoli checkout: arrotondamenti, limiti, sconti e quantità',()=>{
  assert.equal(C.discount(999,10),100);assert.equal(C.discount(200,null,500),200);
  assert.throws(()=>C.discount(200,101),{status:400});
  assert.throws(()=>C.money(-2),{status:400});
  assert.throws(()=>C.rowValues({qty:1.5},{kind:'giftcard',unit_cents:1000,qty:1}),{status:400});
  assert.throws(()=>C.rowValues({unit_euro:1},{kind:'servizio',unit_cents:0,qty:1,customer_package_id:1}),{status:400});
  const row=C.rowValues({unit_euro:30,qty:2,discount_percent:25},{kind:'prodotto',unit_cents:2000,qty:1});
  assert.equal(row.total,4500);assert.equal(row.disc,1500);
});

test('cassa 1C: carrello, resto, ricevuta, movimenti e rollback isolato',{skip:process.env.RUN_WAITLIST_DB_TEST!=='1'},async t=>{
  const db=require('../server/lib/db'),{hydrate}=require('../server/lib/tenant'),{Router}=require('../server/lib/http');
  const hooks=require('../server/lib/hooks'),notifications=require('../server/lib/notifications');
  const client=await db.pool.connect(),saved={query:db.query,one:db.one,many:db.many,tx:db.tx},hookCopy={...hooks};
  const providerCopy={providers:notifications.providers,sendEmail:notifications.sendEmail};
  let queue=Promise.resolve(),n=0;
  const query=(s,p)=>{const next=queue.then(()=>client.query(s,p));queue=next.catch(()=>{});return next;};
  const q={query,one:async(s,p)=>(await query(s,p)).rows[0]||null,many:async(s,p)=>(await query(s,p)).rows};
  await client.query('BEGIN');
  try{
    Object.assign(db,q,{tx:async fn=>{const sp=`checkout_${++n}`;await query(`SAVEPOINT ${sp}`);
      try{const result=await fn(q);await query(`RELEASE SAVEPOINT ${sp}`);return result;}
      catch(e){await query(`ROLLBACK TO SAVEPOINT ${sp}`);await query(`RELEASE SAVEPOINT ${sp}`);throw e;}}});
    for(const key of ['onStatus','changed'])hooks[key]=()=>{};
    notifications.providers=()=>({email:null});
    const salon=hydrate(await q.one(`INSERT INTO tenants(slug,name) VALUES($1,'Cassa sintetica') RETURNING *`,[`cash-${randomUUID()}`]));
    salon.settings.loyalty.enabled=true;
    const foreign=hydrate(await q.one(`INSERT INTO tenants(slug,name) VALUES($1,'Altro sintetico') RETURNING *`,[`cash-other-${randomUUID()}`]));
    const staff=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Operatore sintetico') RETURNING *`,[salon.id]);
    const other=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Secondo sintetico') RETURNING *`,[salon.id]);
    const foreignStaff=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Operatore altro tenant') RETURNING *`,[foreign.id]);
    const owner=await q.one(`INSERT INTO users(tenant_id,username,password_hash,role) VALUES($1,'cash-test','test-only','admin') RETURNING *`,[salon.id]);
    const reception={...owner,role:'receptionist'},operator={...owner,role:'operator',staff_id:staff.id},base={...operator,role:'base'};
    const customer=await q.one(`INSERT INTO customers(tenant_id,first_name,phone,email,points) VALUES($1,'Cliente test','+390000000000','nobody@example.invalid',300) RETURNING *`,[salon.id]);
    const svc=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min) VALUES($1,'donna','Servizio prova',2000,30) RETURNING *`,[salon.id]);
    const product=await q.one(`INSERT INTO products(tenant_id,name,price_cents,stock,retail) VALUES($1,'Prodotto prova',1000,5,true) RETURNING *`,[salon.id]);
    const pack=await q.one(`INSERT INTO packages(tenant_id,name,price_cents,sessions) VALUES($1,'Pacchetto prova',3000,3) RETURNING *`,[salon.id]);
    const promo=await q.one(`INSERT INTO promotions(tenant_id,title,kind,value,code,max_uses) VALUES($1,'Sconto prova','fixed',5,'CASH-TEST',1) RETURNING *`,[salon.id]);
    const gift=await q.one(`INSERT INTO gift_cards(tenant_id,code,initial_cents,balance_cents) VALUES($1,$2,1000,1000) RETURNING *`,[salon.id,U.giftCode()]);
    const router=new Router();for(const route of ['admin-cash','admin-cash-movements','admin-receipts','admin-core','admin-reports'])require(`../server/routes/${route}`)(router);
    async function req(method,path,body,user=owner,tenant=salon,queryParams={},res={}){
      const m=router.match(method,path);assert.ok(m,`${method} ${path}`);
      const r=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
      Object.assign(r,{tenant,user,params:m.params,query:queryParams,ip:'synthetic',headers:{},socket:{}});
      return m.handlers[0](r,res);
    }
    const bill=async()=>req('POST','/api/admin/sales',{customer_id:customer.id});
    let sale;
    await t.test('batch atomico, prezzi originali, modifica riga e versioni',async()=>{
      sale=await bill();
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/items/batch`,{version:sale.version,items:[{kind:'servizio',ref_id:svc.id},{kind:'prodotto',ref_id:99999999}]}),{status:400});
      assert.equal((await req('GET',`/api/admin/sales/${sale.id}`)).items.length,0);
      sale=await req('POST',`/api/admin/sales/${sale.id}/items/batch`,{version:sale.version,items:[
        {kind:'servizio',ref_id:svc.id,staff_id:staff.id},{kind:'prodotto',ref_id:product.id,qty:2},{kind:'giftcard',unit_euro:25},{kind:'pacchetto',ref_id:pack.id}]});
      assert.equal(sale.items.length,4);
      await assert.rejects(req('PUT',`/api/admin/sales/${sale.id}/items/${sale.items[0].id}`,{version:sale.version-1,unit_euro:1}),{status:409});
      await assert.rejects(req('PUT',`/api/admin/sales/${sale.id}/items/${sale.items[0].id}`,{staff_id:foreignStaff.id}),{status:400});
      sale=await req('PUT',`/api/admin/sales/${sale.id}/items/${sale.items[0].id}`,{version:sale.version,unit_euro:30,discount_percent:25,staff_id:other.id});
      assert.equal(sale.items[0].original_unit_cents,2000);assert.equal(sale.items[0].total_cents,2250);
      assert.equal(sale.items[0].staff_id,other.id);assert.equal(sale.total_cents,9750);
    });
    await t.test('sconto totale percentuale e fisso, coupon e punti lato server',async()=>{
      sale=await req('PUT',`/api/admin/sales/${sale.id}`,{version:sale.version,discount_euro:10});
      assert.equal(sale.total_cents,8750);
      sale=await req('PUT',`/api/admin/sales/${sale.id}`,{discount_percent:10,promotion_code:promo.code,points_redeemed:100});
      assert.equal(sale.promo_discount_cents,500);assert.equal(sale.discount_cents,925);
      assert.equal(sale.points_value_cents,500);assert.equal(sale.total_cents,7825);
    });
    await t.test('apertura obbligatoria, resto registrato senza gonfiare i contanti e nessun doppio incasso',async()=>{
      const payload={request_key:randomUUID(),version:sale.version,payments:[{method:'contanti',amount_euro:68.25,tendered_euro:100},{method:'giftcard',amount_euro:10,ref:gift.code}]};
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/close`,payload),{status:400});
      await req('POST','/api/admin/cash/open',{opening:100});
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/close`,{...payload,payments:[{method:'contanti',amount_euro:78.25,tendered_euro:50}]}),{status:400});
      sale=await req('POST',`/api/admin/sales/${sale.id}/close`,payload);
      assert.equal(sale.payments[0].tendered_cents,10000);assert.equal(sale.payments[0].change_cents,3175);
      assert.equal(sale.payments[0].amount_cents,6825);assert.equal(sale.created.giftcards.length,1);
      assert.equal(sale.created.packages.length,1);assert.equal(sale.receipt_snapshot.fiscal.transmitted,false);
      const again=await req('POST',`/api/admin/sales/${sale.id}/close`,payload);
      assert.equal(again.replayed,true);assert.equal(again.payments.length,2);assert.equal(again.created.giftcards[0].id,sale.created.giftcards[0].id);
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/close`,{...payload,payments:[{method:'contanti',amount_euro:78.25}]}),{status:409});
      assert.equal((await q.one('SELECT stock FROM products WHERE id=$1',[product.id])).stock,3);
      assert.equal((await q.one('SELECT points FROM customers WHERE id=$1',[customer.id])).points,268);
    });
    await t.test('ricevuta congelata, PDF, email non configurata e invio simulato idempotente',async()=>{
      await q.query(`UPDATE customers SET first_name='Nome cambiato' WHERE id=$1`,[customer.id]);
      let data;await req('GET',`/api/admin/sales/${sale.id}/receipt.pdf`,null,owner,salon,{},{
        writeHead:(status,headers)=>{assert.equal(status,200);assert.equal(headers['Content-Type'],'application/pdf');},end:d=>{data=d;}});
      assert.ok(data.subarray(0,8).equals(Buffer.from('%PDF-1.4')));
      assert.match(data.toString('latin1'),/DOCUMENTO NON FISCALE/);assert.match(data.toString('latin1'),/Cliente test/);
      assert.doesNotMatch(data.toString('latin1'),/Nome cambiato/);
      await assert.rejects(req('POST',`/api/admin/sales/${sale.id}/receipt/email`,{request_key:randomUUID()}),{status:503});
      let calls=0;notifications.providers=()=>({email:'synthetic',email_from:'sender@example.invalid'});
      notifications.sendEmail=async()=>{calls++;return {status:'inviato'};}; // Nessuna rete o email reale.
      const body={request_key:randomUUID()};
      await req('POST',`/api/admin/sales/${sale.id}/receipt/email`,body);
      assert.equal((await req('POST',`/api/admin/sales/${sale.id}/receipt/email`,body)).replayed,true);
      assert.equal(calls,1);notifications.providers=()=>({email:null});
    });
    await t.test('rettifica della vendita scontata ripristina scorte, punti e benefici una sola volta',async()=>{
      const body={amount_euro:78.25,method:'carta',reason:'Rettifica sintetica',request_key:randomUUID()};
      await req('POST',`/api/admin/sales/${sale.id}/refunds`,body);
      await req('POST',`/api/admin/sales/${sale.id}/refunds`,body);
      assert.equal((await q.one('SELECT points FROM customers WHERE id=$1',[customer.id])).points,300);
      assert.equal((await q.one('SELECT stock FROM products WHERE id=$1',[product.id])).stock,5);
      assert.equal((await q.one('SELECT uses FROM promotions WHERE id=$1',[promo.id])).uses,0);
      assert.equal((await q.one('SELECT balance_cents FROM gift_cards WHERE id=$1',[gift.id])).balance_cents,0);
      const session=await req('GET','/api/admin/cash/session');
      assert.equal(session.summary.expected_cents,16825);
      assert.equal(session.summary.total_cents,0);
      await req('POST','/api/admin/cash/close',{counted:168.25,expected_cents:16825});
    });
    await t.test('versamento/prelievo/spesa senza doppia detrazione; chiusura con versione della quadratura',async()=>{
      await req('POST','/api/admin/cash/open',{opening:200},reception);
      const move=async(kind,amount,extra={})=>req('POST','/api/admin/cash/movements',{kind,amount_euro:amount,description:'Movimento sintetico',request_key:randomUUID(),...extra},reception);
      await move('versamento',50);await move('prelievo',20);
      const key=randomUUID();const expense=await move('spesa',10,{request_key:key});await move('spesa',10,{request_key:key});
      assert.equal((await req('GET','/api/admin/cash/session')).summary.expected_cents,22000);
      const linked=await q.one('SELECT * FROM expenses WHERE cash_movement_id=$1',[expense.id]);assert.equal(linked.amount_cents,1000);
      await assert.rejects(req('DELETE',`/api/admin/r/expenses/${linked.id}`),{status:409});
      await assert.rejects(req('PUT',`/api/admin/r/expenses/${linked.id}`,{amount_cents:20}),{status:409});
      await move('versamento',5);await move('prelievo',5);
      await assert.rejects(req('POST','/api/admin/cash/close',{counted:220,expected_cents:21500}),{status:409});
      await assert.rejects(move('prelievo',9999),{status:400});
      const close=await req('POST','/api/admin/cash/close',{counted:220,expected_cents:22000},reception);
      assert.equal(close.difference_cents,0);
      await assert.rejects(move('spesa',1),{status:400});
    });
    await t.test('ruoli e tenant proteggono righe, ricevute, incassi e movimenti',async()=>{
      for(const actor of [operator,base]){
        await assert.rejects(req('POST','/api/admin/cash/movements',{kind:'versamento',amount_euro:1},actor),{status:403});
        await assert.rejects(req('GET',`/api/admin/sales/${sale.id}/receipt.pdf`,null,actor),{status:403});
      }
      await assert.rejects(req('GET',`/api/admin/sales/${sale.id}/receipt.pdf`,null,owner,foreign),{status:404});
      await assert.rejects(req('GET','/api/admin/cash/sessions',null,reception),{status:403});
      await assert.rejects(req('GET','/api/admin/sales',null,reception,salon,{from:'2025-01-01',to:'2025-01-01'}),{status:403});
    });
    await t.test('coupon scaduto e pacchetto di un servizio diverso non arrivano all’incasso',async()=>{
      let s=await bill();
      s=await req('POST',`/api/admin/sales/${s.id}/items`,{kind:'servizio',ref_id:svc.id});
      await req('PUT',`/api/admin/sales/${s.id}`,{promotion_code:promo.code});
      await q.query('UPDATE promotions SET ends_on=$2 WHERE id=$1',[promo.id,U.addDays(U.todayLocal(),-1)]);
      await req('POST','/api/admin/cash/open',{opening:0});
      await assert.rejects(req('POST',`/api/admin/sales/${s.id}/close`,{payments:[{method:'carta',amount_euro:15}]}),{status:400});
      assert.equal((await q.one('SELECT count(*)::int n FROM payments WHERE sale_id=$1',[s.id])).n,0);
      const cp=await q.one(`INSERT INTO customer_packages(tenant_id,customer_id,name,service_id,sessions_total) VALUES($1,$2,'Sedute errate',$3,2) RETURNING *`,[salon.id,customer.id,svc.id]);
      const otherSvc=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min) VALUES($1,'donna','Altro servizio',1000,15) RETURNING *`,[salon.id]);
      await assert.rejects(req('POST',`/api/admin/sales/${s.id}/items`,{kind:'servizio',ref_id:otherSvc.id,customer_package_id:cp.id}),{status:400});
    });
    await t.test('conto a zero: sedute, omaggi e rettifica tracciata senza inventare pagamenti o rimborsi',async()=>{
      let s=await bill();
      const cp=await q.one(`INSERT INTO customer_packages(tenant_id,customer_id,name,service_id,sessions_total) VALUES($1,$2,'Sedute utilizzabili',$3,2) RETURNING *`,[salon.id,customer.id,svc.id]);
      s=await req('POST',`/api/admin/sales/${s.id}/items/batch`,{items:[
        {kind:'servizio',ref_id:svc.id,customer_package_id:cp.id},
        {kind:'prodotto',ref_id:product.id,discount_percent:100},
        {kind:'giftcard',unit_euro:25,discount_percent:100}]});
      assert.equal(s.total_cents,0);assert.equal(s.items[0].original_unit_cents,2000);
      await assert.rejects(req('PUT',`/api/admin/sales/${s.id}/items/${s.items[0].id}`,{qty:2}),{status:400});
      s=await req('POST',`/api/admin/sales/${s.id}/close`,{payments:[],request_key:randomUUID()});
      assert.equal(s.payments.length,0);assert.equal((await q.one('SELECT sessions_used FROM customer_packages WHERE id=$1',[cp.id])).sessions_used,1);
      const body={reason:'Ripristino gratuito sintetico',request_key:randomUUID()};
      const reversed=await req('POST',`/api/admin/sales/${s.id}/reverse-zero`,body);
      assert.ok(reversed.sale.zero_reversal);assert.equal(reversed.sale.status,'chiusa');
      assert.equal((await req('POST',`/api/admin/sales/${s.id}/reverse-zero`,body)).replayed,true);
      assert.equal((await q.one('SELECT sessions_used FROM customer_packages WHERE id=$1',[cp.id])).sessions_used,0);
      assert.equal((await q.one('SELECT stock FROM products WHERE id=$1',[product.id])).stock,5);
      assert.equal((await q.one('SELECT count(*)::int n FROM sale_refunds WHERE sale_id=$1',[s.id])).n,0);
      assert.equal((await q.one('SELECT status FROM gift_cards WHERE sale_id=$1',[s.id])).status,'annullata');
    });
  }finally{
    Object.assign(db,saved);Object.assign(hooks,hookCopy);Object.assign(notifications,providerCopy);
    await queue;await client.query('ROLLBACK');client.release();await db.pool.end();
  }
});
