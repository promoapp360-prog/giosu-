'use strict';
const db=require('../lib/db'),H=require('../lib/http'),U=require('../lib/util'),auth=require('../lib/auth'),policy=require('../lib/appointment-policy');
const receipts=require('../lib/sale-receipt'),notifications=require('../lib/notifications');
async function load(req){
  auth.require(req.user,'cash.use');
  const s=await db.one('SELECT * FROM sales WHERE tenant_id=$1 AND id=$2',[req.tenant.id,U.int(req.params.id,{min:1})]);
  if(!s)throw H.notFound();policy.assertDailySale(req.user,s);
  if(s.status!=='chiusa')throw H.bad('La ricevuta è disponibile dopo la chiusura del conto');
  const original=s.receipt_snapshot||await receipts.snapshot(db,req.tenant,s,null);
  const returns=await db.many('SELECT amount_cents,method,created_at FROM sale_refunds WHERE tenant_id=$1 AND sale_id=$2 ORDER BY id',[req.tenant.id,s.id]);
  if(s.total_cents===0&&s.fully_refunded_at)returns.push({amount_cents:0,method:'Rettifica conto a zero',created_at:s.fully_refunded_at});
  return {s,data:receipts.document(original,returns)};
}
module.exports=r=>{
  r.get('/api/admin/sales/:id/receipt.pdf',async(req,res)=>{
    const {s,data}=await load(req);
    res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':`inline; filename="ricevuta-gestionale-${s.id}.pdf"`,'Cache-Control':'no-store'});
    res.end(data);
  });
  r.post('/api/admin/sales/:id/receipt/email',async req=>{
    const {s,data}=await load(req),b=await H.parseJson(req);
    if(!/^[a-zA-Z0-9-]{16,80}$/.test(b.request_key||''))throw H.bad('Identificativo invio non valido');
    const customer=await db.one('SELECT email FROM customers WHERE tenant_id=$1 AND id=$2',[req.tenant.id,s.customer_id]);
    if(!customer?.email)throw H.bad('Manca l’email del cliente: aggiornala nella sua scheda');
    if(!notifications.providers().email||!notifications.providers().email_from)throw Object.assign(new H.HttpError(503,'Email non configurata: serve il provider e il mittente del salone.'),{expose:true});
    const delivery=await db.one(`INSERT INTO receipt_deliveries(tenant_id,sale_id,user_id,request_key) VALUES($1,$2,$3,$4)
      ON CONFLICT(tenant_id,request_key) DO NOTHING RETURNING *`,[req.tenant.id,s.id,req.user.id,b.request_key]);
    if(!delivery){
      const old=await db.one('SELECT sale_id,status FROM receipt_deliveries WHERE tenant_id=$1 AND request_key=$2',[req.tenant.id,b.request_key]);
      if(old.sale_id!==s.id)throw H.conflict('Identificativo già utilizzato');
      if(old.status==='inviata')return {ok:true,status:'inviata',replayed:true};
      throw H.conflict('Invio già richiesto. Controlla il registro messaggi prima di richiederlo nuovamente.');
    }
    let status='incerta';
    try{
      const result=await notifications.sendEmail(customer.email,`Ricevuta gestionale #${s.id} · ${req.tenant.settings.brand.name}`,
        'In allegato la ricevuta gestionale. Documento non fiscale: non sostituisce il documento commerciale.',req.tenant,
        [{filename:`ricevuta-${s.id}.pdf`,content:data.toString('base64')}]);
      status=result.status==='inviato'?'inviata':'fallita';
      await db.query(`INSERT INTO notification_log(tenant_id,customer_id,template_key,channel,to_addr,status,error) VALUES($1,$2,'receipt','email',$3,$4,$5)`,
        [req.tenant.id,s.customer_id,customer.email,result.status,result.error||null]);
    }finally{await db.query('UPDATE receipt_deliveries SET status=$2 WHERE id=$1',[delivery.id,status]);}
    if(status!=='inviata')throw Object.assign(new H.HttpError(502,'Invio non riuscito: verifica il registro messaggi.'),{expose:true});
    return {ok:true,status};
  });
};
