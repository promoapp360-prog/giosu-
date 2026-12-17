'use strict';
// Rettifiche gestionali: nessuna chiamata a circuiti di pagamento.
const db = require('./db');
const H = require('./http');
const U = require('./util');
const booking = require('./booking');
const policy = require('./appointment-policy');

async function reverseBenefits(c, t, sale,user) {
  const items = await c.many('SELECT * FROM sale_items WHERE tenant_id=$1 AND sale_id=$2 ORDER BY id', [t.id,sale.id]);
  const used = await c.one('SELECT count(*)::int n FROM customer_packages WHERE tenant_id=$1 AND sale_id=$2 AND sessions_used>0',[t.id,sale.id]);
  const giftUsed = await c.one(`SELECT count(*)::int n FROM gift_cards WHERE tenant_id=$1 AND sale_id=$2 AND balance_cents<initial_cents`,[t.id,sale.id]);
  if (used.n || giftUsed.n) throw H.conflict('Pacchetti o gift card venduti sono già stati utilizzati: occorre prima una rettifica dedicata.');
  for (const i of items) {
    if (i.kind==='prodotto') {
      await c.query('UPDATE products SET stock=stock+$3 WHERE tenant_id=$1 AND id=$2',[t.id,i.ref_id,i.qty]);
      await c.query(`INSERT INTO stock_movements(tenant_id,product_id,qty,kind,sale_id,user_id,note) VALUES($1,$2,$3,'reso',$4,$5,'Rimborso totale vendita')`,[t.id,i.ref_id,i.qty,sale.id,user.id]);
    }
    if (i.customer_package_id) await c.query('UPDATE customer_packages SET sessions_used=GREATEST(0,sessions_used-1) WHERE tenant_id=$1 AND id=$2',[t.id,i.customer_package_id]);
  }
  // Conserva gli abbonamenti venduti come documentazione: saldo annullato tramite scadenza.
  await c.query('UPDATE customer_packages SET expires_on=LEAST(COALESCE(expires_on,CURRENT_DATE),CURRENT_DATE-1) WHERE tenant_id=$1 AND sale_id=$2',[t.id,sale.id]);
  await c.query(`UPDATE gift_cards SET status='annullata',balance_cents=0 WHERE tenant_id=$1 AND sale_id=$2`,[t.id,sale.id]);
  if (sale.customer_id) {
    const ledger=await c.one('SELECT COALESCE(sum(points),0)::int n FROM loyalty_ledger WHERE tenant_id=$1 AND sale_id=$2',[t.id,sale.id]);
    if (ledger.n) {
      await c.query('UPDATE customers SET points=points-$3 WHERE tenant_id=$1 AND id=$2',[t.id,sale.customer_id,ledger.n]);
      await c.query(`INSERT INTO loyalty_ledger(tenant_id,customer_id,points,reason,sale_id) VALUES($1,$2,$3,'Rimborso totale vendita',$4)`,[t.id,sale.customer_id,-ledger.n,sale.id]);
    }
  }
  if (sale.promotion_id) await c.query('UPDATE promotions SET uses=GREATEST(0,uses-1) WHERE tenant_id=$1 AND id=$2',[t.id,sale.promotion_id]);
}

async function refund(t, user, id, b) {
  const amount=U.cents(b.amount_euro,{required:true,name:'Importo rimborso'});
  if (amount<=0) throw H.bad('Indica un importo positivo');
  const method=U.oneOf(b.method,['contanti','carta','giftcard'],'Metodo di restituzione');
  const reason=U.str(b.reason,{required:true,max:1000,name:'Note del rimborso'});
  const key=U.str(b.request_key,{required:true,max:80,name:'Identificativo operazione'});
  if (!/^[A-Za-z0-9-]{16,80}$/.test(key)) throw H.bad('Identificativo operazione non valido');
  return db.tx(async c=>{
    // Appuntamento prima di vendita: ordine identico alla chiusura del conto.
    const link=await c.one('SELECT appointment_id FROM sales WHERE tenant_id=$1 AND id=$2',[t.id,id]);
    if (!link) throw H.notFound('Transazione non trovata');
    const appt=link.appointment_id ? await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,link.appointment_id]) : null;
    const s=await c.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,id]);
    policy.assertDailySale(user,s);
    const prior=await c.one('SELECT * FROM sale_refunds WHERE tenant_id=$1 AND request_key=$2',[t.id,key]);
    if (prior) {
      if (prior.sale_id!==id || prior.amount_cents!==amount || prior.method!==method || prior.reason!==reason) throw H.conflict('Identificativo già usato per un’altra operazione');
      return {refund:prior,appointment:appt,replayed:true};
    }
    if (s.status!=='chiusa' || s.fully_refunded_at) throw H.bad('Transazione non rimborsabile');
    const total=s.refunded_cents+amount;
    if (total>s.total_cents) throw H.bad('Il rimborso supera l’importo residuo della transazione');
    const session=await c.one('SELECT * FROM cash_sessions WHERE tenant_id=$1 AND closed_at IS NULL FOR UPDATE',[t.id]);
    if (!session) throw H.bad('Apri la cassa del giorno prima di registrare un rimborso');
    if (U.localParts(new Date(session.opened_at)).date!==U.todayLocal()) throw H.bad('Chiudi la cassa precedente e apri quella di oggi');
    const full=total===s.total_cents;
    let updated=appt;
    if (full && appt) {
      await booking.restoreOccupancy(c,t,appt);
      updated=await c.one(`UPDATE appointments SET status='confermato',version=version+1,updated_at=now(),
        cancelled_at=NULL,cancel_reason=NULL,reminder_sent_at=NULL WHERE tenant_id=$1 AND id=$2 RETURNING *`,[t.id,appt.id]);
    }
    if (full) await reverseBenefits(c,t,s,user);
    else if (s.customer_id && s.points_earned>0 && s.total_cents>0) {
      const points=Math.floor(s.points_earned*total/s.total_cents)-Math.floor(s.points_earned*s.refunded_cents/s.total_cents);
      if (points) {
        await c.query('UPDATE customers SET points=points-$3 WHERE tenant_id=$1 AND id=$2',[t.id,s.customer_id,points]);
        await c.query(`INSERT INTO loyalty_ledger(tenant_id,customer_id,points,reason,sale_id) VALUES($1,$2,$3,'Rimborso parziale vendita',$4)`,[t.id,s.customer_id,-points,id]);
      }
    }
    let gift=null;
    if (method==='giftcard') {
      if (b.gift_code) {
        gift=await c.one(`SELECT * FROM gift_cards WHERE tenant_id=$1 AND upper(code)=upper($2) FOR UPDATE`,[t.id,U.str(b.gift_code,{max:60})]);
        if (!gift || !['attiva','esaurita'].includes(gift.status) || (gift.expires_on && gift.expires_on<U.todayLocal())) throw H.bad('Gift card di destinazione non valida');
        gift=await c.one(`UPDATE gift_cards SET initial_cents=initial_cents+$3,balance_cents=balance_cents+$3,status='attiva' WHERE tenant_id=$1 AND id=$2 RETURNING *`,[t.id,gift.id,amount]);
      } else {
        gift=await c.one(`INSERT INTO gift_cards(tenant_id,code,initial_cents,balance_cents,customer_id,expires_on,message)
          VALUES($1,$2,$3,$3,$4,CURRENT_DATE+365,'Credito da rimborso gestionale') RETURNING *`,[t.id,U.giftCode(),amount,s.customer_id]);
      }
    }
    const row=await c.one(`INSERT INTO sale_refunds(tenant_id,sale_id,cash_session_id,user_id,amount_cents,method,gift_card_id,reason,request_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,[t.id,id,session.id,user.id,amount,method,gift?.id||null,reason,key]);
    if (method==='contanti') await c.query(`INSERT INTO cash_movements(tenant_id,cash_session_id,user_id,kind,amount_cents,refund_id,description)
      VALUES($1,$2,$3,'rimborso',$4,$5,$6)`,[t.id,session.id,user.id,amount,row.id,`Rimborso conto #${id}: ${reason}`]);
    await c.query(`UPDATE sales SET refunded_cents=$3,fully_refunded_at=CASE WHEN $4 THEN now() ELSE NULL END WHERE tenant_id=$1 AND id=$2`,[t.id,id,total,full]);
    await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'refund','sale',$3,$4)`,
      [t.id,user.id,String(id),{refund_id:row.id,amount_cents:amount,method,total:full,from_status:appt?.status}]);
    return {refund:row,appointment:updated,gift_code:gift?.code||null,replayed:false};
  });
}
async function reverseZero(t,user,id,b){
  if(!policy.financial(user))throw H.forbidden();
  const reason=U.str(b.reason,{required:true,max:500,name:'Motivo dello storno'});
  if(!/^[a-zA-Z0-9-]{16,80}$/.test(b.request_key||''))throw H.bad('Identificativo rettifica non valido');
  return db.tx(async c=>{
    const link=await c.one('SELECT appointment_id FROM sales WHERE tenant_id=$1 AND id=$2',[t.id,id]);if(!link)throw H.notFound();
    const appt=link.appointment_id?await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,link.appointment_id]):null;
    const s=await c.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,id]);
    policy.assertDailySale(user,s);
    if(s.status!=='chiusa'||s.total_cents!==0)throw H.bad('Questo storno è riservato ai conti chiusi a totale zero. Per gli altri usa Rimborso.');
    if(s.fully_refunded_at){
      const old=await c.one(`SELECT data FROM audit_log WHERE tenant_id=$1 AND entity='sale' AND entity_id=$2 AND action='zero_sale_reverse' ORDER BY id DESC LIMIT 1`,[t.id,String(id)]);
      if(old?.data?.request_key===b.request_key&&old.data.reason===reason)return {appointment:null,replayed:true};
      throw H.conflict('Conto a zero già rettificato');
    }
    if(!await require('./cash-ledger').openSessionId(c,t))throw H.bad('Apri prima la cassa del giorno');
    let updated=null;
    if(appt){await booking.restoreOccupancy(c,t,appt);updated=await c.one(`UPDATE appointments SET status='confermato',version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,[appt.id]);}
    await reverseBenefits(c,t,s,user);
    await c.query('UPDATE sales SET fully_refunded_at=now(),version=version+1 WHERE id=$1',[id]);
    await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'zero_sale_reverse','sale',$3,$4)`,
      [t.id,user.id,String(id),{reason,request_key:b.request_key,amount_cents:0}]);
    return {appointment:updated,replayed:false};
  });
}
module.exports={refund,reverseZero};
