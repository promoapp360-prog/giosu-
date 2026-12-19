'use strict';
/*
 * Cassa, vendite e magazzino.
 * IMPORTANTE: il gestionale registra incassi a fini gestionali. NON emette documenti fiscali
 * (scontrino elettronico / documento commerciale): per quello serve un registratore telematico
 * o un servizio certificato AdE da integrare (vedi docs/INTEGRAZIONI.md).
 */
const db = require('../lib/db');
const H = require('../lib/http');
const U = require('../lib/util');
const auth = require('../lib/auth');
const events = require('../lib/events');
const hooks = require('../lib/hooks');
const { audit } = require('./admin-core');
const policy=require('../lib/appointment-policy');
const refunds=require('../lib/refunds');
const checkout=require('../lib/checkout');
const {recalc}=checkout;
const {openSessionId,sessionSummary}=require('../lib/cash-ledger');
const receipts=require('../lib/sale-receipt');
const {createHash}=require('node:crypto');

const METHODS = ['contanti', 'carta', 'bancomat', 'satispay', 'bonifico', 'giftcard', 'acconto', 'altro'];

async function saleDetail(t, id, user) {
  const s = await db.one(`SELECT s.*, c.first_name, c.last_name, c.points AS customer_points, p.title AS promo_title, p.code AS promo_code
                            FROM sales s LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN promotions p ON p.id=s.promotion_id
                           WHERE s.tenant_id=$1 AND s.id=$2`, [t.id, id]);
  if (!s) throw H.notFound('Conto non trovato');
  if(user)policy.assertDailySale(user,s);
  const items = await db.many('SELECT i.*, st.name staff_name FROM sale_items i LEFT JOIN staff st ON st.id=i.staff_id WHERE i.sale_id=$1 ORDER BY i.id', [id]);
  const payments = await db.many('SELECT * FROM payments WHERE sale_id=$1 ORDER BY id', [id]);
  const packages = s.customer_id ? await db.many(`SELECT * FROM customer_packages WHERE tenant_id=$1 AND customer_id=$2 AND sessions_used < sessions_total
                                                   AND (expires_on IS NULL OR expires_on >= $3)`, [t.id, s.customer_id,U.todayLocal()]) : [];
  let recalcd;
  if (s.status === 'aperta') recalcd = await db.tx(c => recalc(c, t, id));
  else {
    const pv = s.receipt_snapshot?.points_value_cents??((s.points_redeemed || 0) * (t.settings.loyalty.euro_per_point_cents || 0));
    recalcd = { points_value_cents: pv, promo_discount_cents: Math.max(0, s.subtotal_cents - s.total_cents - s.discount_cents - pv) };
  }
  const returned=await db.many(`SELECT r.*,u.display_name,u.username,g.code gift_code FROM sale_refunds r
    JOIN users u ON u.id=r.user_id LEFT JOIN gift_cards g ON g.id=r.gift_card_id WHERE r.tenant_id=$1 AND r.sale_id=$2 ORDER BY r.id`,[t.id,id]);
  const zero=s.total_cents===0&&s.fully_refunded_at?await db.one(`SELECT data,created_at FROM audit_log WHERE tenant_id=$1 AND entity='sale' AND entity_id=$2 AND action='zero_sale_reverse' ORDER BY id DESC LIMIT 1`,[t.id,String(id)]):null;
  return { ...s, ...recalcd,zero_reversal:zero, first_name: s.first_name, last_name: s.last_name, customer_points: s.customer_points, promo_title: s.promo_title, promo_code: s.promo_code,
    items, payments, packages, refunds:returned,paid_cents: payments.reduce((a, p) => a + p.amount_cents, 0)-s.refunded_cents, loyalty: t.settings.loyalty };
}

module.exports = function (r) {
  // ---------------- Sessione di cassa ----------------
  r.get('/api/admin/cash/session', async req => {
    auth.require(req.user, 'cash.use');
    const s = await db.one(`SELECT cs.*, u.username opened_by_name FROM cash_sessions cs LEFT JOIN users u ON u.id=cs.opened_by WHERE cs.tenant_id=$1 AND cs.closed_at IS NULL`, [req.tenant.id]);
    if(s&&!policy.owner(req.user)&&U.localParts(new Date(s.opened_at)).date!==U.todayLocal())throw H.forbidden('La cassa precedente deve essere chiusa dal proprietario.');
    const openSales = await db.many(`SELECT s.id, s.total_cents, s.created_at, c.first_name, c.last_name, s.appointment_id FROM sales s LEFT JOIN customers c ON c.id=s.customer_id
                                      WHERE s.tenant_id=$1 AND s.status='aperta' AND ($2::boolean OR s.created_at >= $3) ORDER BY s.created_at`, [req.tenant.id,policy.owner(req.user),U.localToUtc(U.todayLocal(),'00:00')]);
    const today = U.todayLocal();
    const closedToday = await db.many(`SELECT s.id, s.total_cents,s.refunded_cents, s.closed_at, c.first_name, c.last_name,
                                          (SELECT string_agg(method, ', ') FROM payments p WHERE p.sale_id=s.id) methods
                                        FROM sales s LEFT JOIN customers c ON c.id=s.customer_id
                                        WHERE s.tenant_id=$1 AND s.status='chiusa' AND s.closed_at >= $2 ORDER BY s.closed_at DESC`, [req.tenant.id, U.localToUtc(today, '00:00')]);
    return { session: s, summary: s ? await sessionSummary(req.tenant, s.id) : null, open_sales: openSales, closed_today: closedToday };
  });
  r.post('/api/admin/cash/open', async req => {
    auth.require(req.user, 'cash.use');
    const b = await H.parseJson(req);
    try {
      return await db.tx(async c=>{
        const row=await c.one('INSERT INTO cash_sessions(tenant_id, opened_by, opening_cents) VALUES ($1,$2,$3) RETURNING *',[req.tenant.id,req.user.id,checkout.money(b.opening||0,'Fondo cassa')]);
        await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'cash_open','cash_session',$3,$4)`,
          [req.tenant.id,req.user.id,String(row.id),{opening_cents:row.opening_cents}]);return row;
      });
    } catch (e) { if (e.code === '23505') throw H.conflict('La cassa è già aperta'); throw e; }
  });
  r.post('/api/admin/cash/close', async req => {
    auth.require(req.user, 'cash.use');
    const b = await H.parseJson(req);
    const result=await db.tx(async c=>{
      const s=await c.one('SELECT * FROM cash_sessions WHERE tenant_id=$1 AND closed_at IS NULL FOR UPDATE',[req.tenant.id]);
      if(!s)throw H.bad('Nessuna cassa aperta');
      if(b.session_id!==undefined&&+b.session_id!==s.id)throw H.conflict('La sessione è cambiata: riapri la chiusura cassa.');
      if(!policy.owner(req.user)&&U.localParts(new Date(s.opened_at)).date!==U.todayLocal())throw H.forbidden('La Reception può chiudere solo la cassa del giorno.');
       const sum=await sessionSummary(req.tenant,s.id,c);
       const expected=sum.expected_cents,counted=U.cents(b.counted,{required:true,name:'Contanti contati'});
       if(b.expected_cents!==undefined&&+b.expected_cents!==expected)throw H.conflict('I movimenti sono cambiati: aggiorna i contanti attesi prima di chiudere.');
      if(counted<0)throw H.bad('Il contante contato non può essere negativo');
      const row=await c.one(`UPDATE cash_sessions SET closed_at=now(),closed_by=$2,counted_cents=$3,expected_cents=$4,notes=$5 WHERE id=$1 RETURNING *`,
        [s.id,req.user.id,counted,expected,U.str(b.notes,{max:1000})]);
       await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'cash_close','cash_session',$3,$4)`,
         [req.tenant.id,req.user.id,String(s.id),{expected,counted}]);
      return {session:row,summary:sum,difference_cents:counted-expected};
    });
    return result;
  });
  r.get('/api/admin/cash/sessions', async req => {
    auth.require(req.user, 'cash.reports');
    return db.many(`SELECT cs.*, uo.username opened_by_name, uc.username closed_by_name,
                        ((SELECT COALESCE(sum(total_cents),0)::int FROM sales WHERE cash_session_id=cs.id AND status='chiusa')
                         -(SELECT COALESCE(sum(amount_cents),0)::int FROM sale_refunds WHERE cash_session_id=cs.id)) total_cents
                      FROM cash_sessions cs LEFT JOIN users uo ON uo.id=cs.opened_by LEFT JOIN users uc ON uc.id=cs.closed_by
                     WHERE cs.tenant_id=$1 ORDER BY cs.opened_at DESC LIMIT 100`, [req.tenant.id]);
  });

  // ---------------- Vendite / conti ----------------
  r.post('/api/admin/sales', async req => {
    auth.require(req.user, 'cash.use');
    const t = req.tenant;
    const b = await H.parseJson(req);
    const apptId = b.appointment_id ? U.int(b.appointment_id, { min: 1 }) : null;
    const id = await db.tx(async c => {
      let customerId = b.customer_id ? U.int(b.customer_id, { min: 1 }) : null;
      let appt = null;
      if (apptId) {
        appt = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [t.id, apptId]);
        if (!appt) throw H.bad('Appuntamento non valido');
        const existing = await c.one(`SELECT * FROM sales WHERE tenant_id=$1 AND appointment_id=$2 AND status<>'annullata' AND fully_refunded_at IS NULL ORDER BY id DESC LIMIT 1`, [t.id,apptId]);
        if (existing) {policy.assertDailySale(req.user,existing);return existing.id;}
        policy.assertCheckout(appt);
        customerId = appt.customer_id;
      }
      if (customerId) { const ok = await c.one('SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2', [t.id, customerId]); if (!ok) throw H.bad('Cliente non valido'); }
      const sale = await c.one(`INSERT INTO sales(tenant_id, customer_id, appointment_id, user_id) VALUES ($1,$2,$3,$4) RETURNING id`, [t.id, customerId, apptId, req.user.id]);
      if (appt) {
        const items = await c.many('SELECT * FROM appointment_services WHERE appointment_id=$1 ORDER BY sort', [apptId]);
        for (const it of items) {
          await c.query(`INSERT INTO sale_items(tenant_id, sale_id, kind, ref_id, name, qty, unit_cents, total_cents, staff_id,original_unit_cents) VALUES ($1,$2,'servizio',$3,$4,1,$5,$5,$6,$5)`,
            [t.id, sale.id, it.service_id, it.name, it.price_cents, it.staff_id||appt.staff_id]);
        }
      }
      return sale.id;
    });
    return saleDetail(t, id,req.user);
  });

  r.get('/api/admin/sales', async req => {
    auth.require(req.user, 'cash.use');
    const from = U.date(req.query.from || U.todayLocal()); const to = U.date(req.query.to || from);
    if(!policy.owner(req.user)&&(from!==U.todayLocal()||to!==U.todayLocal()))throw H.forbidden('La Reception può consultare solo gli incassi di oggi.');
    return db.many(`SELECT s.*, c.first_name, c.last_name, (SELECT string_agg(name, ', ') FROM sale_items WHERE sale_id=s.id) items,
                           (SELECT string_agg(method || ' ' || to_char(amount_cents/100.0, 'FM999990.00'), ', ') FROM payments WHERE sale_id=s.id) pays
                      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id
                     WHERE s.tenant_id=$1 AND COALESCE(s.closed_at, s.created_at) >= $2 AND COALESCE(s.closed_at, s.created_at) < $3 ORDER BY s.id DESC`,
      [req.tenant.id, U.localToUtc(from, '00:00'), U.localToUtc(U.addDays(to, 1), '00:00')]);
  });

  r.get('/api/admin/sales/:id', async req => { auth.require(req.user, 'cash.use'); return saleDetail(req.tenant, U.int(req.params.id, { min: 1 }),req.user); });
  r.post('/api/admin/sales/:id/refunds',async req=>{
    auth.require(req.user,'cash.refund');
    const result=await refunds.refund(req.tenant,req.user,U.int(req.params.id,{min:1}),await H.parseJson(req));
    if(result.appointment)hooks.changed(req.tenant,result.appointment,'refund');
    events.publish(req.tenant.id,'cash',{});
    return {...result,sale:await saleDetail(req.tenant,U.int(req.params.id),req.user)};
  });
  r.post('/api/admin/sales/:id/reverse-zero',async req=>{
    auth.require(req.user,'cash.refund');
    const id=U.int(req.params.id,{min:1}),result=await refunds.reverseZero(req.tenant,req.user,id,await H.parseJson(req));
    if(result.appointment)hooks.changed(req.tenant,result.appointment,'refund');
    events.publish(req.tenant.id,'cash',{});
    return {...result,sale:await saleDetail(req.tenant,id,req.user)};
  });

  async function openSale(c, t, id,user,version) {
    const s = await c.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [t.id, id]);
    if (!s) throw H.notFound('Conto non trovato');
    if(user)policy.assertDailySale(user,s);
    if (s.status !== 'aperta') throw H.bad('Il conto è già chiuso');
    if(version!==undefined&&+version!==s.version)throw H.conflict('Il conto è stato aggiornato. Ricarica prima di modificare.');
    return s;
  }

  r.post('/api/admin/sales/:id/items', async req => {
    auth.require(req.user, 'cash.use');
    const t = req.tenant; const id = U.int(req.params.id, { min: 1 });
    const b = await H.parseJson(req);
    await db.tx(async c => {
      const sale = await openSale(c, t, id,req.user,b.version);
      await checkout.addItem(c,t,sale,b);
      await c.query('UPDATE sales SET version=version+1 WHERE id=$1',[id]);
      await recalc(c, t, id);
    });
    return saleDetail(t, id);
  });

  r.post('/api/admin/sales/:id/items/batch',async req=>{
    auth.require(req.user,'cash.use');const t=req.tenant,id=U.int(req.params.id,{min:1}),b=await H.parseJson(req);
    if(!Array.isArray(b.items)||!b.items.length||b.items.length>50||b.items.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw H.bad('Seleziona da 1 a 50 articoli validi');
    await db.tx(async c=>{
      const s=await openSale(c,t,id,req.user,b.version);
      for(const row of b.items)await checkout.addItem(c,t,s,row);
      await c.query('UPDATE sales SET version=version+1 WHERE id=$1',[id]);await recalc(c,t,id);
    });return saleDetail(t,id,req.user);
  });
  r.put('/api/admin/sales/:id/items/:itemId',async req=>{
    auth.require(req.user,'cash.use');const t=req.tenant,id=U.int(req.params.id,{min:1}),b=await H.parseJson(req);
    await db.tx(async c=>{
      const s=await openSale(c,t,id,req.user,b.version);
      const item=await c.one('SELECT * FROM sale_items WHERE tenant_id=$1 AND sale_id=$2 AND id=$3',[t.id,id,U.int(req.params.itemId,{min:1})]);
      if(!item)throw H.notFound('Riga non trovata');
      if(b.customer_package_id!==undefined){
        if(item.kind!=='servizio')throw H.bad('Il pacchetto copre solo i servizi');
        let cp=null;
        if(b.customer_package_id){
          cp=await c.one(`SELECT * FROM customer_packages WHERE tenant_id=$1 AND id=$2 AND customer_id=$3
            AND sessions_used<sessions_total AND (expires_on IS NULL OR expires_on >= $4)`,[t.id,U.int(b.customer_package_id,{min:1}),s.customer_id,U.todayLocal()]);
          if(!cp||(cp.service_id&&cp.service_id!==item.ref_id))throw H.bad('Pacchetto non utilizzabile');
        }
        const wasCovered=!!item.customer_package_id;
        item.customer_package_id=cp?.id||null;item.name=item.name.replace(/\s+\(pacchetto:.*\)$/,'')+(cp?` (pacchetto: ${cp.name})`:'');
        if(cp){item.unit_cents=0;b.unit_euro=0;b.qty=1;}
        else if(wasCovered&&b.unit_euro===undefined)item.unit_cents=item.original_unit_cents??0;
      }
      const v=checkout.rowValues(b,item),sid=b.staff_id===undefined?item.staff_id:await checkout.staff(c,t,b.staff_id);
      await c.query(`UPDATE sale_items SET unit_cents=$2,qty=$3,discount_percent=$4,discount_value_cents=$5,discount_cents=$6,total_cents=$7,staff_id=$8,
        original_unit_cents=COALESCE(original_unit_cents,unit_cents),name=$9,customer_package_id=$10 WHERE id=$1`,
        [item.id,v.unit,v.qty,v.percent,v.fixed,v.disc,v.total,sid,item.kind==='giftcard'?`Gift card ${U.euro(v.unit)}`:item.name,item.customer_package_id]);
      await c.query('UPDATE sales SET version=version+1 WHERE id=$1',[id]);await recalc(c,t,id);
    });return saleDetail(t,id,req.user);
  });

  r.delete('/api/admin/sales/:id/items/:itemId', async req => {
    auth.require(req.user, 'cash.use');
    const t = req.tenant; const id = U.int(req.params.id, { min: 1 });
    await db.tx(async c => {
      await openSale(c, t, id,req.user,req.query.version);
      await c.query('DELETE FROM sale_items WHERE sale_id=$1 AND id=$2', [id, U.int(req.params.itemId)]);
      await c.query('UPDATE sales SET version=version+1 WHERE id=$1',[id]);
      await recalc(c, t, id);
    });
    return saleDetail(t, id);
  });

  r.put('/api/admin/sales/:id', async req => {
    auth.require(req.user, 'cash.use');
    const t = req.tenant; const id = U.int(req.params.id, { min: 1 });
    const b = await H.parseJson(req);
    await db.tx(async c => {
      const sale = await openSale(c, t, id,req.user,b.version);
      if (b.customer_id !== undefined) {
        const cid = b.customer_id ? U.int(b.customer_id, { min: 1 }) : null;
        if (cid) { const ok = await c.one('SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2', [t.id, cid]); if (!ok) throw H.bad('Cliente non valido'); }
        if(cid!==sale.customer_id&&await c.one(`SELECT id FROM sale_items WHERE sale_id=$1 AND (customer_package_id IS NOT NULL OR kind='pacchetto') LIMIT 1`,[id]))throw H.bad('Rimuovi prima pacchetti e sedute da pacchetto prima di cambiare cliente');
        await c.query('UPDATE sales SET customer_id=$2, points_redeemed=0 WHERE id=$1', [id, cid]);
      }
      if(b.discount_percent!==undefined)await c.query('UPDATE sales SET discount_percent=$2,discount_value_cents=0 WHERE id=$1',[id,U.num(b.discount_percent,{required:true,min:0,max:100})]);
      else if (b.discount_euro !== undefined) await c.query('UPDATE sales SET discount_percent=NULL,discount_value_cents=$2 WHERE id=$1', [id, checkout.money(b.discount_euro || 0,'Sconto')]);
      if (b.notes !== undefined) await c.query('UPDATE sales SET notes=$2 WHERE id=$1', [id, U.str(b.notes, { max: 1000 })]);
      if (b.promotion_code !== undefined || b.promotion_id !== undefined) {
        let promo = null;
        if (b.promotion_code) promo = await c.one('SELECT * FROM promotions WHERE tenant_id=$1 AND upper(code)=upper($2)', [t.id, String(b.promotion_code).trim()]);
        else if (b.promotion_id) promo = await c.one('SELECT * FROM promotions WHERE tenant_id=$1 AND id=$2', [t.id, U.int(b.promotion_id)]);
        if ((b.promotion_code || b.promotion_id) && !promo) throw H.bad('Promozione non trovata');
        if (promo) {
          const today = U.todayLocal();
          if (!promo.active || (promo.starts_on && promo.starts_on > today) || (promo.ends_on && promo.ends_on < today)) throw H.bad('Promozione non attiva oggi');
          if (promo.max_uses && promo.uses >= promo.max_uses) throw H.bad('Promozione esaurita');
          if (promo.birthday) {
            const cu = sale.customer_id ? await c.one('SELECT birth_date FROM customers WHERE id=$1', [sale.customer_id]) : null;
            if (!cu || !cu.birth_date || cu.birth_date.slice(5, 7) !== today.slice(5, 7)) throw H.bad('Promozione valida solo nel mese di compleanno del cliente');
          }
        }
        await c.query('UPDATE sales SET promotion_id=$2 WHERE id=$1', [id, promo ? promo.id : null]);
      }
      if (b.points_redeemed !== undefined) {
        const pts = U.int(b.points_redeemed || 0, { min: 0, name: 'Punti' });
        if (pts) {
          if (!t.settings.loyalty.enabled) throw H.bad('Programma fedeltà disattivato');
          const cu = await c.one('SELECT points FROM customers WHERE id=$1', [sale.customer_id]);
          if (!cu || cu.points < pts) throw H.bad('Punti insufficienti');
          if (pts < t.settings.loyalty.min_redeem_points) throw H.bad(`Minimo ${t.settings.loyalty.min_redeem_points} punti per lo sconto`);
        }
        await c.query('UPDATE sales SET points_redeemed=$2 WHERE id=$1', [id, pts]);
      }
      await c.query('UPDATE sales SET version=version+1 WHERE id=$1',[id]);
      await recalc(c, t, id);
    });
    return saleDetail(t, id);
  });

  // Chiusura conto: pagamenti (anche misti), gift card, pacchetti, magazzino, punti, stato appuntamento
  r.post('/api/admin/sales/:id/close', async req => {
    auth.require(req.user, 'cash.use');
    const t = req.tenant; const id = U.int(req.params.id, { min: 1 });
    const b = await H.parseJson(req);
    if(b.request_key!==undefined&&!/^[a-zA-Z0-9-]{16,80}$/.test(b.request_key))throw H.bad('Identificativo incasso non valido');
    if(!Array.isArray(b.payments)||b.payments.length>12)throw H.bad('Indica i metodi di pagamento');
    const inputPayments=b.payments.map(p=>{
      if(!p||typeof p!=='object'||Array.isArray(p))throw H.bad('Pagamento non valido');
      const method=U.oneOf(p.method,METHODS,'Metodo'),amount=checkout.money(p.amount_euro,'Importo pagamento');
      const tendered=method==='contanti'?(p.tendered_euro===undefined||p.tendered_euro===''?amount:checkout.money(p.tendered_euro,'Contanti ricevuti')):amount;
      if(tendered<amount)throw H.bad('I contanti ricevuti sono inferiori alla quota da incassare');
      return {method,amount,tendered,change:tendered-amount,ref:U.str(p.ref,{max:60})||null};
    }).filter(p=>p.amount>0);
    const requestHash=createHash('sha256').update(JSON.stringify(inputPayments)).digest('hex');
    const result = await db.tx(async c => {
      const link=await c.one('SELECT appointment_id FROM sales WHERE tenant_id=$1 AND id=$2',[t.id,id]);
      if(!link)throw H.notFound();
      const lockedAppt=link.appointment_id?await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,link.appointment_id]):null;
      const locked=await c.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,id]);
      policy.assertDailySale(req.user,locked);
      if(locked.status==='chiusa'&&b.request_key&&locked.close_request_key===b.request_key){
        if(locked.close_request_hash!==requestHash)throw H.conflict('Identificativo già usato con pagamenti diversi');
        return {created:{giftcards:await c.many('SELECT * FROM gift_cards WHERE tenant_id=$1 AND sale_id=$2',[t.id,id]),
          packages:await c.many('SELECT * FROM customer_packages WHERE tenant_id=$1 AND sale_id=$2',[t.id,id])},appt:null,replayed:true};
      }
      if(link.appointment_id){if(!lockedAppt)throw H.notFound();policy.assertCheckout(lockedAppt);}
      await openSale(c, t, id,req.user,b.version);
      const sale = await recalc(c, t, id);
      const items = await c.many('SELECT * FROM sale_items WHERE sale_id=$1', [id]);
      if (!items.length) throw H.bad('Il conto è vuoto');
      const payments=inputPayments;
      const paid = payments.reduce((a, p) => a + p.amount, 0);
      if (paid !== sale.total_cents) throw H.bad(`I pagamenti (${U.euro(paid)}) non corrispondono al totale (${U.euro(sale.total_cents)})`);
      const sessionId = await openSessionId(c, t);
      if (!sessionId) throw H.bad('Apri la cassa del giorno prima di registrare l’incasso');
      await checkout.validatePromotion(c,t,sale,{lock:true});
      if(sale.points_redeemed){
        if(!t.settings.loyalty.enabled||sale.points_redeemed<t.settings.loyalty.min_redeem_points)throw H.bad('Sconto fedeltà non più valido');
        if(sale.points_redeemed*t.settings.loyalty.euro_per_point_cents>sale.points_value_cents)throw H.bad('Riduci i punti: il loro valore supera il dovuto');
      }
      for(const it of items){
        const v=checkout.rowValues({},it);
        if(v.total!==it.total_cents)throw H.bad('Riga non coerente: verifica prezzo e quantità');
        if(it.customer_package_id){
          const cp=await c.one(`SELECT * FROM customer_packages WHERE tenant_id=$1 AND id=$2 AND customer_id=$3 FOR UPDATE`,[t.id,it.customer_package_id,sale.customer_id]);
          if(!cp||cp.sessions_used>=cp.sessions_total||(cp.expires_on&&cp.expires_on<U.todayLocal())||(cp.service_id&&cp.service_id!==it.ref_id))throw H.bad('Pacchetto non più utilizzabile');
        }
      }
      for (const p of payments) {
        if (p.method === 'giftcard') {
          if (!p.ref) throw H.bad('Indica il codice della gift card');
          const g = await c.one(`SELECT * FROM gift_cards WHERE tenant_id=$1 AND upper(code)=upper($2) FOR UPDATE`, [t.id, p.ref.trim()]);
          if (!g || g.status !== 'attiva' || (g.expires_on && g.expires_on < U.todayLocal())) throw H.bad('Gift card non valida o scaduta');
          if (g.balance_cents < p.amount) throw H.bad(`Saldo gift card insufficiente (${U.euro(g.balance_cents)})`);
          await c.query(`UPDATE gift_cards SET balance_cents=balance_cents-$2, status=CASE WHEN balance_cents-$2=0 THEN 'esaurita' ELSE status END WHERE id=$1`, [g.id, p.amount]);
          p.ref = g.code;
        }
        await c.query('INSERT INTO payments(tenant_id, sale_id, method, amount_cents, ref,tendered_cents,change_cents) VALUES ($1,$2,$3,$4,$5,$6,$7)', [t.id, id, p.method, p.amount, p.ref,p.tendered,p.change]);
      }
      const created = { giftcards: [], packages: [] };
      for (const it of items) {
        if (it.kind === 'prodotto') {
          await c.query('UPDATE products SET stock=stock-$2 WHERE id=$1', [it.ref_id, it.qty]);
          await c.query(`INSERT INTO stock_movements(tenant_id, product_id, qty, kind, sale_id, user_id, note) VALUES ($1,$2,$3,'vendita',$4,$5,'Vendita al banco')`, [t.id, it.ref_id, -it.qty, id, req.user.id]);
        }
        if (it.customer_package_id) {
          const cp = await c.one('UPDATE customer_packages SET sessions_used=sessions_used+1 WHERE id=$1 AND sessions_used < sessions_total RETURNING id', [it.customer_package_id]);
          if (!cp) throw H.bad('Sedute del pacchetto esaurite');
        }
        if (it.kind === 'pacchetto') {
          const p = await c.one('SELECT * FROM packages WHERE id=$1', [it.ref_id]);
          if(!p||!sale.customer_id)throw H.bad('Pacchetto o cliente non più disponibile');
          for (let q = 0; q < Math.round(it.qty); q++) {
            const cp = await c.one(`INSERT INTO customer_packages(tenant_id, customer_id, package_id, name, service_id, sessions_total, expires_on, sale_id)
                                    VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7::int IS NULL THEN NULL ELSE CURRENT_DATE + $7::int END, $8) RETURNING *`,
              [t.id, sale.customer_id, p.id, p.name, p.service_id, p.sessions, p.validity_days, id]);
            created.packages.push(cp);
          }
        }
        if (it.kind === 'giftcard') {
          for (let q = 0; q < Math.round(it.qty); q++) {
            const g = await c.one(`INSERT INTO gift_cards(tenant_id, code, initial_cents, balance_cents, customer_id, sale_id, expires_on) VALUES ($1,$2,$3,$3,$4,$5, CURRENT_DATE + 365) RETURNING *`,
              [t.id, U.giftCode(), it.unit_cents, sale.customer_id, id]);
            created.giftcards.push(g);
          }
        }
      }
      let earned = 0;
      if (sale.customer_id && t.settings.loyalty.enabled) {
        if (sale.points_redeemed) {
          const cu = await c.one('UPDATE customers SET points=points-$2 WHERE id=$1 AND points >= $2 RETURNING id', [sale.customer_id, sale.points_redeemed]);
          if (!cu) throw H.bad('Punti insufficienti');
          await c.query('INSERT INTO loyalty_ledger(tenant_id, customer_id, points, reason, sale_id) VALUES ($1,$2,$3,$4,$5)', [t.id, sale.customer_id, -sale.points_redeemed, 'Sconto fedeltà', id]);
        }
        const eligible = payments.filter(p => p.method !== 'giftcard').reduce((a, p) => a + p.amount, 0);
        earned = Math.floor(eligible / 100 * (t.settings.loyalty.points_per_euro || 0));
        if (earned > 0) {
          await c.query('UPDATE customers SET points=points+$2 WHERE id=$1', [sale.customer_id, earned]);
          await c.query('INSERT INTO loyalty_ledger(tenant_id, customer_id, points, reason, sale_id) VALUES ($1,$2,$3,$4,$5)', [t.id, sale.customer_id, earned, 'Acquisto', id]);
        }
      }
      if (sale.promotion_id) await c.query('UPDATE promotions SET uses=uses+1 WHERE id=$1', [sale.promotion_id]);
      const closed=await c.one(`UPDATE sales SET status='chiusa', closed_at=now(), cash_session_id=$2, points_earned=$3,
        close_request_key=$4,close_request_hash=$5,version=version+1 WHERE id=$1 RETURNING *`, [id, sessionId, earned,b.request_key||null,requestHash]);
      const snapshot=await receipts.snapshot(c,t,{...sale,...closed},req.user);
      await c.query('UPDATE sales SET receipt_snapshot=$2 WHERE id=$1',[id,snapshot]);
      let appt = null;
      if (sale.appointment_id) {
        appt = await c.one(`UPDATE appointments SET status='completato', version=version+1, updated_at=now() WHERE id=$1 AND status NOT IN ('cancellato') RETURNING *`, [sale.appointment_id]);
      }
      if (sale.customer_id) await c.query('UPDATE customers SET last_visit_at=now() WHERE id=$1', [sale.customer_id]);
      await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'sale_close','sale',$3,$4)`,
        [t.id,req.user.id,String(id),{total_cents:sale.total_cents,cash_session_id:sessionId,non_fiscale:true}]);
      return { created, appt };
    });
    if (result.appt) hooks.onStatus(t, result.appt, 'in_lavorazione');
    events.publish(t.id, 'cash', {});
    return { ...(await saleDetail(t, id)), created: result.created,replayed:!!result.replayed };
  });

  // I conti aperti si annullano; gli incassi chiusi si rettificano nel registro rimborsi.
  r.post('/api/admin/sales/:id/void', async req => {
    auth.require(req.user,'cash.use');
    const t = req.tenant; const id = U.int(req.params.id, { min: 1 });
    const b = await H.parseJson(req);
    await db.tx(async c => {
      const s = await c.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [t.id, id]);
      if (!s) throw H.notFound();
      if(b.version!==undefined&&+b.version!==s.version)throw H.conflict('Il conto è stato aggiornato: ricaricalo prima di annullare.');
      if (s.status === 'annullata') throw H.bad('Conto già annullato');
      policy.assertDailySale(req.user,s);
      if (s.status === 'aperta') { auth.require(req.user, 'cash.use'); await c.query(`UPDATE sales SET status='annullata' WHERE id=$1`, [id]); return; }
      throw H.bad('Per rettificare un conto chiuso usa Rimborso: occorrono importo, metodo e note.');
    });
    await audit(req, 'sale_void', 'sale', id);
    events.publish(t.id, 'cash', {});
    return { ok: true };
  });

  r.get('/api/admin/giftcards/lookup', async req => {
    auth.require(req.user, 'cash.use');
    const g = await db.one('SELECT g.*, c.first_name, c.last_name FROM gift_cards g LEFT JOIN customers c ON c.id=g.customer_id WHERE g.tenant_id=$1 AND upper(g.code)=upper($2)', [req.tenant.id, String(req.query.code || '').trim()]);
    if (!g) throw H.notFound('Gift card non trovata');
    return g;
  });

  // ---------------- Magazzino ----------------
  r.post('/api/admin/stock/move', async req => {
    auth.require(req.user, 'inventory.manage');
    const t = req.tenant;
    const b = await H.parseJson(req);
    const kind = U.oneOf(b.kind, ['carico', 'scarico', 'uso', 'rettifica'], 'Tipo movimento');
    let qty = U.num(b.qty, { required: true, min: -100000, max: 100000, name: 'Quantità' });
    if (kind === 'carico') qty = Math.abs(qty); if (kind === 'scarico' || kind === 'uso') qty = -Math.abs(qty);
    return db.tx(async c => {
      const p = await c.one('SELECT * FROM products WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [t.id, U.int(b.product_id, { min: 1 })]);
      if (!p) throw H.bad('Prodotto non valido');
      const cost = b.unit_cost_euro !== undefined && b.unit_cost_euro !== '' ? U.cents(b.unit_cost_euro) : null;
      await c.query(`INSERT INTO stock_movements(tenant_id, product_id, qty, kind, note, user_id, unit_cost_cents, appointment_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [t.id, p.id, qty, kind, U.str(b.note, { max: 300 }), req.user.id, cost, b.appointment_id ? U.int(b.appointment_id) : null]);
      if (kind === 'carico' && cost !== null) await c.query('UPDATE products SET cost_cents=$2 WHERE id=$1', [p.id, cost]);
      return c.one('UPDATE products SET stock=stock+$2 WHERE id=$1 RETURNING *', [p.id, qty]);
    });
  });
  r.get('/api/admin/stock/movements', async req => {
    auth.require(req.user, 'inventory.manage', 'inventory.view');
    const pid = req.query.product_id ? U.int(req.query.product_id) : null;
    return db.many(`SELECT m.*, p.name product_name, p.unit, u.username FROM stock_movements m JOIN products p ON p.id=m.product_id LEFT JOIN users u ON u.id=m.user_id
                     WHERE m.tenant_id=$1 AND ($2::int IS NULL OR m.product_id=$2) ORDER BY m.created_at DESC LIMIT 300`, [req.tenant.id, pid]);
  });
  r.get('/api/admin/inventory/summary', async req => {
    auth.require(req.user, 'inventory.manage', 'inventory.view');
    const t = req.tenant;
    const value = await db.one(`SELECT COALESCE(sum(GREATEST(stock,0) * cost_cents),0)::bigint cost_value, COALESCE(sum(GREATEST(stock,0) * price_cents),0)::bigint retail_value,
                                       count(*) FILTER (WHERE min_stock > 0 AND stock <= min_stock AND active)::int low_count, count(*) FILTER (WHERE active)::int products
                                  FROM products WHERE tenant_id=$1`, [t.id]);
    const low = await db.many('SELECT id, name, stock, min_stock, unit FROM products WHERE tenant_id=$1 AND active AND min_stock > 0 AND stock <= min_stock ORDER BY stock - min_stock LIMIT 50', [t.id]);
    const top = await db.many(`SELECT p.id, p.name, sum(i.qty)::float qty, sum(i.total_cents)::int revenue FROM sale_items i JOIN sales s ON s.id=i.sale_id JOIN products p ON p.id=i.ref_id
                                WHERE s.tenant_id=$1 AND s.status='chiusa' AND i.kind='prodotto' AND s.closed_at > now() - interval '90 days' GROUP BY p.id ORDER BY qty DESC LIMIT 10`, [t.id]);
    return { ...value, low, top };
  });
};
