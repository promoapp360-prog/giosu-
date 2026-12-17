'use strict';
const U=require('./util'),{pdf}=require('./document-pdf'),fiscal=require('./fiscal-adapter');
async function snapshot(c,t,s,actor){
  const customer=s.customer_id?await c.one('SELECT first_name,last_name FROM customers WHERE tenant_id=$1 AND id=$2',[t.id,s.customer_id]):null;
  const items=await c.many(`SELECT i.*,st.name staff_name FROM sale_items i LEFT JOIN staff st ON st.id=i.staff_id AND st.tenant_id=i.tenant_id
    WHERE i.tenant_id=$1 AND i.sale_id=$2 ORDER BY i.id`,[t.id,s.id]);
  const payments=await c.many('SELECT method,amount_cents,tendered_cents,change_cents,ref FROM payments WHERE tenant_id=$1 AND sale_id=$2 ORDER BY id',[t.id,s.id]);
  const gifts=await c.many('SELECT code,initial_cents,expires_on FROM gift_cards WHERE tenant_id=$1 AND sale_id=$2 ORDER BY id',[t.id,s.id]);
  const seller={name:t.settings.brand.name||t.name,...t.settings.contact};
  return {schema:1,sale_id:s.id,closed_at:s.closed_at,seller,
    author:actor?.display_name||actor?.username||'Operatore',customer:customer?[customer.first_name,customer.last_name].filter(Boolean).join(' '):'Cliente occasionale',
    items,payments,gifts,subtotal_cents:s.subtotal_cents,discount_cents:s.discount_cents,total_cents:s.total_cents,
    points_redeemed:s.points_redeemed,points_earned:s.points_earned,
    points_value_cents:s.points_value_cents||0,promo_discount_cents:s.promo_discount_cents||0,fiscal:fiscal.metadata()};
}
function document(s,returns=[]){
  const ml={contanti:'Contanti',carta:'Carta/POS',bancomat:'Bancomat',bonifico:'Bonifico',giftcard:'Gift card',satispay:'Satispay',acconto:'Acconto',altro:'Altro'};
  return pdf([s.seller.name,s.seller.legal_name||'',[s.seller.address,s.seller.zip,s.seller.city].filter(Boolean).join(' '),
    s.seller.vat?`P. IVA ${s.seller.vat}`:'',
    `RICEVUTA GESTIONALE #${s.sale_id} - DOCUMENTO NON FISCALE`,
    `Data ${U.fmtDateIt(new Date(s.closed_at))} ore ${U.fmtTimeIt(new Date(s.closed_at))}`,
    `Operatore cassa: ${s.author}`,`Cliente: ${s.customer}`,'',
    ...s.items.flatMap(i=>[
      `${i.name} - ${+i.qty} x ${U.euro(i.unit_cents)} = ${U.euro(i.total_cents)}`,
      `  Listino ${U.euro(i.original_unit_cents??i.unit_cents)} - sconto riga ${U.euro(i.discount_cents)}${i.staff_name?` - Eseguito da ${i.staff_name}`:''}`]),
    '',`Subtotale: ${U.euro(s.subtotal_cents)}`,`Sconto conto: ${U.euro(s.discount_cents)}`,
    `Coupon: ${U.euro(s.promo_discount_cents)}`,`Punti utilizzati: ${s.points_redeemed||0} (${U.euro(s.points_value_cents)})`,
    `TOTALE ORIGINARIO: ${U.euro(s.total_cents)}`,'PAGAMENTI:',
    ...s.payments.map(p=>`${ml[p.method]||p.method}: ${U.euro(p.amount_cents)}${p.method==='contanti'?` - ricevuti ${U.euro(p.tendered_cents??p.amount_cents)} - resto ${U.euro(p.change_cents||0)}`:''}`),
    ...(s.gifts||[]).map(g=>`Gift card emessa: ${g.code} - valore ${U.euro(g.initial_cents)} - scadenza ${g.expires_on||''}`),
    ...(returns.length?['','RETTIFICHE SUCCESSIVE (pagamenti originari invariati):',...returns.map(r=>`${U.fmtDateIt(new Date(r.created_at))}: rimborso ${U.euro(r.amount_cents)} - ${ml[r.method]||r.method}`),
      `Incasso netto: ${U.euro(s.total_cents-returns.reduce((n,r)=>n+r.amount_cents,0))}`]:[]),
    '','Documento non fiscale. Non sostituisce il documento commerciale del registratore telematico.']);
}
module.exports={snapshot,document};
