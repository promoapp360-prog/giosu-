'use strict';
const db=require('../lib/db'),H=require('../lib/http'),U=require('../lib/util'),auth=require('../lib/auth'),policy=require('../lib/appointment-policy');
const {money}=require('../lib/checkout'),{openSessionId,sessionSummary}=require('../lib/cash-ledger'),events=require('../lib/events');
module.exports=r=>{
  r.post('/api/admin/cash/movements',async req=>{
    auth.require(req.user,'cash.use');const b=await H.parseJson(req),t=req.tenant;
    const kind=U.oneOf(b.kind,['versamento','prelievo','spesa'],'Movimento'),amount=money(b.amount_euro);
    if(!amount)throw H.bad('Indica un importo maggiore di zero');
    const description=U.str(b.description,{required:true,max:500,name:'Motivo'});
    if(!/^[a-zA-Z0-9-]{16,80}$/.test(b.request_key||''))throw H.bad('Identificativo movimento non valido');
    const result=await db.tx(async c=>{
      const session=await openSessionId(c,t);if(!session)throw H.bad('Apri prima la cassa del giorno');
      const old=await c.one('SELECT * FROM cash_movements WHERE tenant_id=$1 AND request_key=$2',[t.id,b.request_key]);
      if(old){
        policy.assertDailySale(req.user,old);
        if(old.kind!==kind||old.amount_cents!==amount||old.description!==description)throw H.conflict('Identificativo movimento già utilizzato');
        return {...old,replayed:true};
      }
      const summary=await sessionSummary(t,session,c);
      if(kind!=='versamento'&&amount>summary.expected_cents)throw H.bad('Il movimento supera i contanti attesi nel cassetto');
      const row=await c.one(`INSERT INTO cash_movements(tenant_id,cash_session_id,user_id,kind,amount_cents,description,request_key)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[t.id,session,req.user.id,kind,amount,description,b.request_key]);
      if(kind==='spesa')await c.query(`INSERT INTO expenses(tenant_id,spent_on,description,amount_cents,method,category,cash_movement_id)
        VALUES($1,$2,$3,$4,'contanti','altro',$5)`,[t.id,U.todayLocal(),description,amount,row.id]);
      await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'cash_movement','cash_session',$3,$4)`,
        [t.id,req.user.id,String(session),{kind,amount_cents:amount,movement_id:row.id}]);
      return row;
    });
    events.publish(t.id,'cash',{});return result;
  });
};
