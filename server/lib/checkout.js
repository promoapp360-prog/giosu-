'use strict';
// Calcoli in centesimi e validazioni condivise da righe singole, selezioni multiple e chiusura.
const U=require('./util'),H=require('./http');
function money(value,name='Importo'){
  const n=U.cents(value,{required:true,name});
  if(!Number.isSafeInteger(n)||n<0||n>100000000)throw H.bad(`${name} non valido`);
  if(Math.abs(Number(String(value).replace(',','.'))*100-n)>0.000001)throw H.bad(`${name}: usa al massimo due decimali`);
  return n;
}
function discount(base,percent,fixed=0){
  const p=percent===null||percent===undefined?null:Math.round(U.num(percent,{required:true,min:0,max:100,name:'Percentuale'})*100)/100;
  if(!Number.isSafeInteger(base)||base<0)throw H.bad('Importo non valido');
  return Math.min(base,p===null?Math.max(0,fixed):Math.round(base*p/100));
}
function rowValues(b,old){
  const unit=b.unit_euro===undefined?old.unit_cents:money(b.unit_euro,'Prezzo');
  const qty=b.qty===undefined?+old.qty:U.num(b.qty,{required:true,min:0.01,max:999,name:'Quantità'});
  if(Math.abs(qty*100-Math.round(qty*100))>0.000001)throw H.bad('Quantità: usa al massimo due decimali');
  if(old.kind!=='prodotto'&&!Number.isInteger(qty))throw H.bad('Per servizi, pacchetti e gift card usa quantità intere');
  if(old.customer_package_id&&(qty!==1||unit!==0))throw H.bad('Una seduta da pacchetto ha quantità uno e prezzo zero');
  if(old.kind==='giftcard'&&unit<=0)throw H.bad('Il valore della gift card deve essere positivo');
  const gross=Math.round(unit*qty);
  if(!Number.isSafeInteger(gross)||gross>100000000)throw H.bad('Totale riga troppo elevato');
  let percent=old.discount_percent??null,fixed=old.discount_value_cents??old.discount_cents??0;
  if(b.discount_percent!==undefined){percent=Math.round(U.num(b.discount_percent,{required:true,min:0,max:100,name:'Sconto percentuale'})*100)/100;fixed=0;}
  else if(b.discount_euro!==undefined){percent=null;fixed=money(b.discount_euro||0,'Sconto');}
  const disc=discount(gross,percent,fixed);
  return {unit,qty,percent,fixed,disc,total:gross-disc};
}
async function staff(c,t,id){
  if(id===null||id===''||id===undefined)return null;
  const sid=U.int(id,{min:1});
  if(!await c.one('SELECT id FROM staff WHERE tenant_id=$1 AND id=$2 AND active',[t.id,sid]))throw H.bad('Operatore non valido');
  return sid;
}
async function validatePromotion(c,t,sale,{lock=false}={}){
  if(!sale.promotion_id)return null;
  const p=await c.one(`SELECT * FROM promotions WHERE tenant_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[t.id,sale.promotion_id]);
  const day=U.todayLocal();
  if(!p||!p.active||(p.starts_on&&p.starts_on>day)||(p.ends_on&&p.ends_on<day))throw H.bad('Il coupon non è più attivo');
  if(p.max_uses&&p.uses>=p.max_uses)throw H.bad('Coupon esaurito');
  if(p.birthday){
    const cu=await c.one('SELECT birth_date FROM customers WHERE tenant_id=$1 AND id=$2',[t.id,sale.customer_id]);
    if(!cu?.birth_date||cu.birth_date.slice(5,7)!==day.slice(5,7))throw H.bad('Coupon valido solo nel mese di compleanno');
  }
  return p;
}
async function recalc(c,t,id){
  const s=await c.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,id]);
  if(!s)throw H.notFound('Conto non trovato');if(s.status!=='aperta')return s;
  const items=await c.many('SELECT * FROM sale_items WHERE tenant_id=$1 AND sale_id=$2',[t.id,id]);
  const subtotal=items.reduce((n,i)=>n+i.total_cents,0);
  if(subtotal>100000000)throw H.bad('Totale conto troppo elevato');
  let promo=0;
  if(s.promotion_id){
    const p=await c.one('SELECT * FROM promotions WHERE tenant_id=$1 AND id=$2',[t.id,s.promotion_id]);
    if(p){
      const eligible=items.filter(i=>!p.service_ids.length||(i.kind==='servizio'&&p.service_ids.includes(i.ref_id)));
      const base=eligible.reduce((n,i)=>n+i.total_cents,0);
      promo=discount(base,p.kind==='percent'?Math.min(100,p.value):null,p.kind==='percent'?0:Math.round(p.value*100));
    }
  }
  const fixed=s.discount_value_cents??s.discount_cents;
  const manual=discount(subtotal-promo,s.discount_percent,fixed);
  const requested=(s.points_redeemed||0)*(t.settings.loyalty.euro_per_point_cents||0);
  const points=Math.min(requested,subtotal-promo-manual),total=subtotal-promo-manual-points;
  const row=await c.one('UPDATE sales SET subtotal_cents=$2,discount_cents=$3,discount_value_cents=$4,total_cents=$5 WHERE id=$1 RETURNING *',[id,subtotal,manual,fixed,total]);
  return {...row,promo_discount_cents:promo,points_value_cents:points};
}
async function addItem(c,t,sale,b){
  const kind=U.oneOf(b.kind,['servizio','prodotto','pacchetto','giftcard'],'Tipo');
  const sid=await staff(c,t,b.staff_id);
  let name,unit,original,ref=b.ref_id?U.int(b.ref_id,{min:1}):null,cpId=null;
  if(kind==='giftcard'){
    unit=money(b.unit_euro,'Valore gift card');original=unit;name=`Gift card ${U.euro(unit)}`;ref=null;
  }else{
    const table={servizio:'services',prodotto:'products',pacchetto:'packages'}[kind];
    const item=await c.one(`SELECT * FROM ${table} WHERE tenant_id=$1 AND id=$2 AND active`,[t.id,ref]);
    if(!item)throw H.bad('Articolo non disponibile');
    name=(kind==='pacchetto'?'Pacchetto: ':'')+item.name;unit=item.price_cents;original=unit;
    if(kind==='servizio'){
      const priced=(await require('./service-pricing').attach(c,t.id,[item]))[0];
      if(require('./service-pricing').needsChoice([priced])&&!sid)throw H.bad('Seleziona l’operatore per applicare il prezzo del servizio');
      const amount=require('./service-pricing').price(priced,sid);
      if(amount===null)throw H.bad('Prezzo del servizio da impostare per questo operatore');
      unit=amount;original=amount;
    }
    if(kind==='pacchetto'&&!sale.customer_id)throw H.bad('Associa un cliente prima di vendere un pacchetto');
    if(b.customer_package_id){
      if(kind!=='servizio')throw H.bad('Il pacchetto può coprire solo un servizio');
      const cp=await c.one(`SELECT * FROM customer_packages WHERE tenant_id=$1 AND id=$2 AND customer_id=$3
        AND sessions_used<sessions_total AND (expires_on IS NULL OR expires_on >= $4)`,[t.id,U.int(b.customer_package_id,{min:1}),sale.customer_id,U.todayLocal()]);
      if(!cp||(cp.service_id&&cp.service_id!==ref))throw H.bad('Pacchetto non utilizzabile per questo servizio');
      cpId=cp.id;unit=0;name=`${name} (pacchetto: ${cp.name})`;
    }
  }
  const v=rowValues(b,{kind,unit_cents:unit,qty:1,customer_package_id:cpId});
  return c.one(`INSERT INTO sale_items(tenant_id,sale_id,kind,ref_id,name,qty,unit_cents,original_unit_cents,discount_cents,
    discount_value_cents,discount_percent,total_cents,staff_id,customer_package_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [t.id,sale.id,kind,ref,name,v.qty,v.unit,original,v.disc,v.fixed,v.percent,v.total,sid,cpId]);
}
module.exports={money,discount,rowValues,staff,recalc,addItem,validatePromotion};
