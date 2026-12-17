'use strict';
const db=require('../lib/db'),H=require('../lib/http'),U=require('../lib/util'),auth=require('../lib/auth');
const policy=require('../lib/appointment-policy'),booking=require('../lib/booking'),events=require('../lib/events');
module.exports=r=>{
  r.get('/api/admin/agenda/activity',async req=>{
    auth.require(req.user,'agenda.view');
    const scope=policy.ownCalendar(req.user)?req.user.staff_id||-1:null;
    return db.many(`SELECT a.id,a.status,a.starts_at,a.updated_at FROM appointments a WHERE a.tenant_id=$1
      AND ($2::int IS NULL OR a.staff_id=$2 OR EXISTS(SELECT 1 FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$2))
      ORDER BY a.updated_at DESC,a.id DESC LIMIT 25`,[req.tenant.id,scope]);
  });
  r.post('/api/admin/agenda/blocks',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    const b=await H.parseJson(req),description=U.str(b.description,{required:true,max:250,name:'Descrizione'});
    if(!Array.isArray(b.slots)||!b.slots.length||b.slots.length>50)throw H.bad('Seleziona da 1 a 50 fasce');
    const slots=b.slots.map(s=>{
      const date=U.date(s?.date,{required:true}),staff=U.int(s.staff_id,{required:true,min:1});
      if(policy.ownCalendar(req.user)&&staff!==req.user.staff_id)throw H.forbidden();
      if(!U.TIME_RE.test(s.time||'')||!U.TIME_RE.test(s.end_time||'')&&s.end_time!=='24:00'||s.end_time<=s.time)throw H.bad('La fine deve essere successiva all’inizio');
      return {staff,start:U.localToUtc(date,s.time),end:s.end_time==='24:00'?U.localToUtc(U.addDays(date,1),'00:00'):U.localToUtc(date,s.end_time)};
    });
    const result=await db.tx(async c=>{
      for(const sid of [...new Set(slots.map(s=>s.staff))].sort((a,b)=>a-b)){
        if(!await c.one('SELECT id FROM staff WHERE tenant_id=$1 AND id=$2 AND active',[req.tenant.id,sid]))throw H.bad('Operatore non valido');
        await booking.lockStaff(c,sid);
      }
      const result=[];
      for(const s of slots){
        await booking.assertFree(c,req.tenant.id,s.staff,[[s.start,s.end]]);
        await booking.assertNoAbsence(c,req.tenant.id,s.staff,s.start,s.end);
        const row=await c.one(`INSERT INTO absences(tenant_id,staff_id,kind,starts_at,ends_at,reason) VALUES($1,$2,'altro',$3,$4,$5) RETURNING *`,
          [req.tenant.id,s.staff,s.start,s.end,description]);
        await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id,data) VALUES($1,$2,'agenda_block_create','absence',$3,$4)`,
          [req.tenant.id,req.user.id,String(row.id),{staff_id:s.staff}]);result.push(row);
      }return result;
    });
    events.publish(req.tenant.id,'appointments',{});return {blocks:result};
  });
  r.delete('/api/admin/agenda/blocks/:id',async req=>{
    auth.require(req.user,'agenda.edit','agenda.own');
    await db.tx(async c=>{
      const id=U.int(req.params.id,{min:1}),row=await c.one(`SELECT x.* FROM absences x WHERE x.tenant_id=$1 AND x.id=$2 AND EXISTS
        (SELECT 1 FROM audit_log l WHERE l.tenant_id=x.tenant_id AND l.entity='absence' AND l.entity_id=x.id::text AND l.action='agenda_block_create') FOR UPDATE`,[req.tenant.id,id]);
      if(!row||policy.ownCalendar(req.user)&&row.staff_id!==req.user.staff_id)throw H.notFound();
      await booking.lockStaff(c,row.staff_id);
      await c.query('DELETE FROM absences WHERE tenant_id=$1 AND id=$2',[req.tenant.id,id]);
      await c.query(`INSERT INTO audit_log(tenant_id,user_id,action,entity,entity_id) VALUES($1,$2,'agenda_block_remove','absence',$3)`,[req.tenant.id,req.user.id,String(id)]);
    });events.publish(req.tenant.id,'appointments',{});return {ok:true};
  });
};
