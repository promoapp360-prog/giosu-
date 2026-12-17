'use strict';
const db=require('../lib/db'),H=require('../lib/http'),U=require('../lib/util'),auth=require('../lib/auth');
const policy=require('../lib/appointment-policy'),notifications=require('../lib/notifications');
const {pdf}=require('../lib/document-pdf');
const {audit}=require('./admin-core');

async function load(req,id){
  const q=await db.one(`SELECT q.*,a.customer_id,c.first_name,c.last_name,c.email,u.display_name,u.username
    FROM appointment_quotes q JOIN appointments a ON a.id=q.appointment_id AND a.tenant_id=q.tenant_id
    LEFT JOIN customers c ON c.id=a.customer_id AND c.tenant_id=q.tenant_id
    JOIN users u ON u.id=q.created_by WHERE q.tenant_id=$1 AND q.id=$2`,[req.tenant.id,id]);
  if(!q)throw H.notFound('Preventivo non trovato');
  policy.assertDailySale(req.user,q);
  return q;
}
function document(t,q){
  return pdf([t.settings.brand.name||t.name,t.settings.contact.address||'',
    `PREVENTIVO ${q.document_number}${q.status==='annullato'?' - ANNULLATO':''}`,
    `Data: ${U.fmtDateIt(new Date(q.created_at))} - Autore: ${q.display_name||q.username}`,
    `Cliente: ${[q.first_name,q.last_name].filter(Boolean).join(' ')||'Cliente occasionale'}`,'',
    ...q.rows.map(r=>`${r.name} - ${r.qty} x ${U.euro(r.unit_cents)} = ${U.euro(r.total_cents)}`),'',
    `Sconto: ${U.euro(q.discount_cents)}`,`TOTALE: ${U.euro(q.total_cents)}`,
    'Documento non fiscale. Non costituisce ricevuta di pagamento.']);
}
module.exports=r=>{
  r.get('/api/admin/appointments/:id/quotes',async req=>{
    auth.require(req.user,'cash.use');
    const a=await db.one('SELECT id FROM appointments WHERE tenant_id=$1 AND id=$2',[req.tenant.id,U.int(req.params.id,{min:1})]);
    if(!a)throw H.notFound();
    const rows=await db.many('SELECT q.*,u.display_name,u.username FROM appointment_quotes q JOIN users u ON u.id=q.created_by WHERE q.tenant_id=$1 AND q.appointment_id=$2 ORDER BY q.id DESC',[req.tenant.id,a.id]);
    return rows.filter(q=>policy.owner(req.user)||U.localParts(new Date(q.created_at)).date===U.todayLocal());
  });
  r.post('/api/admin/appointments/:id/quotes',async req=>{
    auth.require(req.user,'cash.use');
    const b=await H.parseJson(req),t=req.tenant,id=U.int(req.params.id,{min:1});
    const saved=await db.tx(async c=>{
      const a=await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[t.id,id]);
      if(!a)throw H.notFound();
      policy.assertMutable(a);
      if(!Array.isArray(b.rows)||!b.rows.length||b.rows.length>40)throw H.bad('Inserisci da 1 a 40 righe');
      const rows=b.rows.map(x=>{
        const name=U.str(x.name,{required:true,max:200,name:'Descrizione'}),qty=U.num(x.qty,{required:true,min:0.01,max:999});
        const unit=U.cents(x.unit_euro,{required:true,name:'Prezzo'});if(unit<0)throw H.bad('Prezzo non valido');
        const total=Math.round(qty*unit);if(!Number.isSafeInteger(total)||total>100000000)throw H.bad('Importo troppo elevato');
        return {name,qty,unit_cents:unit,total_cents:total};
      });
      const subtotal=rows.reduce((n,x)=>n+x.total_cents,0),discount=U.cents(b.discount_euro||0);
      if(discount<0||discount>subtotal||subtotal>100000000)throw H.bad('Sconto o totale non valido');
      const seq=await c.one(`INSERT INTO quote_sequences(tenant_id,last_number) VALUES($1,1)
        ON CONFLICT(tenant_id) DO UPDATE SET last_number=quote_sequences.last_number+1 RETURNING last_number`,[t.id]);
      return c.one(`INSERT INTO appointment_quotes(tenant_id,appointment_id,sequence_number,document_number,created_by,rows,discount_cents,total_cents)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[t.id,id,seq.last_number,`${t.slug}/${seq.last_number}`,req.user.id,JSON.stringify(rows),discount,subtotal-discount]);
    });
    await audit(req,'quote_create','quote',saved.id);
    return saved;
  });
  r.get('/api/admin/quotes/:id/pdf',async(req,res)=>{
    auth.require(req.user,'cash.use');const q=await load(req,U.int(req.params.id,{min:1}));
    H.send(res,200,document(req.tenant,q),{'Content-Type':'application/pdf','Cache-Control':'no-store','Content-Disposition':`inline; filename="preventivo-${q.sequence_number}.pdf"`});
  });
  r.post('/api/admin/quotes/:id/cancel',async req=>{
    auth.require(req.user,'cash.use');const q=await load(req,U.int(req.params.id,{min:1}));
    const result=await db.one(`UPDATE appointment_quotes SET status='annullato',cancelled_at=now() WHERE tenant_id=$1 AND id=$2 AND status='emesso' RETURNING *`,[req.tenant.id,q.id]);
    if(!result)throw H.conflict('Preventivo già annullato');
    await audit(req,'quote_cancel','quote',q.id);return result;
  });
  r.post('/api/admin/quotes/:id/email',async req=>{
    auth.require(req.user,'cash.use');const q=await load(req,U.int(req.params.id,{min:1}));
    if(!q.email)throw H.bad('Manca l’email del cliente');
    if(!notifications.providers().email||!notifications.providers().email_from)throw Object.assign(new H.HttpError(503,'Email non configurata: serve il provider e il mittente del salone.'),{expose:true});
    const result=await notifications.sendEmail(q.email,`Preventivo ${q.document_number} · ${req.tenant.name}`,
      `In allegato il preventivo ${q.document_number}${q.status==='annullato'?' ANNULLATO':''}.\nTotale ${U.euro(q.total_cents)}.\nDocumento non fiscale.`,req.tenant,
      [{filename:`preventivo-${q.sequence_number}.pdf`,content:document(req.tenant,q).toString('base64')}]);
    await db.query(`INSERT INTO notification_log(tenant_id,customer_id,appointment_id,template_key,channel,to_addr,status,error)
      VALUES($1,$2,$3,'quote','email',$4,$5,$6)`,[req.tenant.id,q.customer_id,q.appointment_id,q.email,result.status,result.error||null]);
    if(result.status!=='inviato')throw Object.assign(new H.HttpError(502,'Invio non riuscito: consulta il registro messaggi.'),{expose:true});
    return {ok:true,status:result.status};
  });
};
