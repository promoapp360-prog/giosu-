'use strict';
// Deriva finestre libere senza riscrivere appuntamenti, snapshot o blocchi esistenti.
function subtract(start,end,blocks){
  let spans=[[start,end]];
  for(const [bs,be]of blocks)spans=spans.flatMap(([a,b])=>bs>=b||be<=a?[[a,b]]:[[a,Math.min(b,bs)],[Math.max(a,be),b]].filter(([s,e])=>e>s));
  return spans;
}
function windows(appointments,busy,absences){
  const out=[];
  for(const a of appointments){
    if(['cancellato','assente','completato'].includes(a.status))continue;
    for(const s of a.services||[]){
      if(!(s.processing_min>0))continue;
      const staffId=s.staff_id||a.staff_id,start=+new Date(s.starts_at)+(s.processing_start_min||0)*60000;
      const end=Math.min(+new Date(s.ends_at),start+s.processing_min*60000);
      if(end<=start)continue;
      const blocked=busy.filter(b=>b.staff_id===staffId).map(b=>[+new Date(b.starts_at),+new Date(b.ends_at)])
        .concat(absences.filter(b=>!b.staff_id||b.staff_id===staffId).map(b=>[+new Date(b.starts_at),+new Date(b.ends_at)]));
      for(const [from,to]of subtract(start,end,blocked))if(to-from>=5*60000)out.push({appointment_id:a.id,staff_id:staffId,starts_at:new Date(from).toISOString(),ends_at:new Date(to).toISOString()});
    }
  }
  return out;
}
async function existing(q,tenantId,staffIds,start,end,exclude=null){
  return q.many(`SELECT COALESCE(x.staff_id,a.staff_id) staff_id,
    x.starts_at+make_interval(mins=>COALESCE(x.processing_start_snapshot,p.processing_start_min,s.processing_start_min,0)) starts_at,
    LEAST(x.ends_at,x.starts_at+make_interval(mins=>COALESCE(x.processing_start_snapshot,p.processing_start_min,s.processing_start_min,0)
      +COALESCE(x.processing_snapshot,p.processing_min,s.processing_min,0))) ends_at
    FROM appointments a JOIN appointment_services x ON x.appointment_id=a.id AND x.tenant_id=a.tenant_id
    LEFT JOIN services s ON s.id=x.service_id AND s.tenant_id=x.tenant_id
    LEFT JOIN appointment_service_timings p ON p.appointment_service_id=x.id AND p.tenant_id=x.tenant_id
    WHERE a.tenant_id=$1 AND COALESCE(x.staff_id,a.staff_id)=ANY($2::int[]) AND x.starts_at<$4 AND x.ends_at>$3
      AND ($5::int IS NULL OR a.id<>$5) AND a.status NOT IN('completato','cancellato','assente')
      AND COALESCE(x.processing_snapshot,p.processing_min,s.processing_min,0)>0`,[tenantId,staffIds,start,end,exclude]);
}
function fits(start,end,spans){
  const a=+new Date(start),b=+new Date(end);
  return spans.every(w=>a<+new Date(w.starts_at)||a>=+new Date(w.ends_at)||b<=+new Date(w.ends_at));
}
async function assertFit(q,tenantId,staffId,start,end,exclude=null){
  if(!fits(start,end,await existing(q,tenantId,[staffId],start,end,exclude)))
    throw require('./http').conflict('Il servizio deve terminare prima della fine della posa e della ripresa del lavoro dell’operatore');
}
module.exports={subtract,windows,existing,fits,assertFit};
