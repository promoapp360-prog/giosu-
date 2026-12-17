'use strict';
const db=require('../lib/db'),H=require('../lib/http'),U=require('../lib/util'),auth=require('../lib/auth'),events=require('../lib/events');
module.exports=function(r){
  r.put('/api/admin/services/:id/operator-prices',async req=>{
    auth.require(req.user,'services.manage');
    const id=U.int(req.params.id,{min:1,required:true}),b=await H.parseJson(req);
    if(b.operator_pricing_only!==undefined&&typeof b.operator_pricing_only!=='boolean')throw H.bad('Scelta del prezzo standard non valida');
    if(!Array.isArray(b.prices)||b.prices.length>100)throw H.bad('Elenco prezzi non valido');
    const seen=new Set(),entries=b.prices.map(p=>{
      const staff_id=U.int(p.staff_id,{min:1,required:true});
      if(seen.has(staff_id))throw H.bad('Operatore ripetuto');seen.add(staff_id);
      return{staff_id,price_cents:p.price_euros===null||typeof p.price_euros==='string'&&!p.price_euros.trim()?null:U.cents(p.price_euros,{min:0,required:true,name:'Prezzo operatore'})};
    });
    await db.tx(async q=>{
      const service=await q.one('SELECT id,operator_pricing_only FROM services WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenant.id,id]);
      if(!service)throw H.notFound();
      const standard=b.standard_price_euros===undefined||b.standard_price_euros===null||typeof b.standard_price_euros==='string'&&!b.standard_price_euros.trim()?null:U.cents(b.standard_price_euros,{min:0,required:true,name:'Prezzo standard'});
      if(service.operator_pricing_only&&b.operator_pricing_only===false&&standard===null)throw H.bad('Imposta esplicitamente il prezzo standard prima di disattivare i prezzi solo per operatore');
      for(const p of entries){
        if(!await q.one('SELECT id FROM staff WHERE tenant_id=$1 AND id=$2',[req.tenant.id,p.staff_id]))throw H.bad('Operatore non valido');
        if(p.price_cents===null)await q.query('DELETE FROM service_operator_prices WHERE tenant_id=$1 AND service_id=$2 AND staff_id=$3',[req.tenant.id,id,p.staff_id]);
        else await q.query(`INSERT INTO service_operator_prices(tenant_id,service_id,staff_id,price_cents) VALUES($1,$2,$3,$4)
          ON CONFLICT(tenant_id,service_id,staff_id) DO UPDATE SET price_cents=EXCLUDED.price_cents,updated_at=now()`,[req.tenant.id,id,p.staff_id,p.price_cents]);
      }
      if(b.operator_pricing_only!==undefined)await q.query('UPDATE services SET operator_pricing_only=$3 WHERE tenant_id=$1 AND id=$2',[req.tenant.id,id,U.bool(b.operator_pricing_only)]);
      if(standard!==null)await q.query('UPDATE services SET price_cents=$3 WHERE tenant_id=$1 AND id=$2',[req.tenant.id,id,standard]);
      await q.query('INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,$3,$4,$5,$6)',[req.tenant.id,req.user.id,'operator_prices','services',String(id),{prices:entries}]);
    });
    events.publish(req.tenant.id,'appointments',{});return{ok:true};
  });
};
