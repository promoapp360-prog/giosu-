'use strict';
async function preserveLegacy(q,tenantId,serviceId){
  await q.query(`INSERT INTO appointment_service_timings(tenant_id,appointment_service_id,processing_start_min,processing_min,buffer_min)
    SELECT x.tenant_id,x.id,COALESCE(x.processing_start_snapshot,s.processing_start_min,0),
      COALESCE(x.processing_snapshot,s.processing_min,0),COALESCE(x.buffer_snapshot,s.buffer_min,0)
    FROM appointment_services x JOIN services s ON s.id=x.service_id AND s.tenant_id=x.tenant_id
    WHERE x.tenant_id=$1 AND x.service_id=$2 AND
      (x.processing_start_snapshot IS NULL OR x.processing_snapshot IS NULL OR x.buffer_snapshot IS NULL)
    ON CONFLICT(tenant_id,appointment_service_id) DO NOTHING`,[tenantId,serviceId]);
}
module.exports={preserveLegacy};
