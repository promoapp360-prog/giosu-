'use strict';
const db=require('./db'),U=require('./util'),H=require('./http');
async function openSessionId(c,t){
  const s=await c.one('SELECT id,opened_at FROM cash_sessions WHERE tenant_id=$1 AND closed_at IS NULL FOR UPDATE',[t.id]);
  if(s&&U.localParts(new Date(s.opened_at)).date!==U.todayLocal())throw H.bad('Chiudi la cassa precedente e apri quella di oggi');
  return s?.id||null;
}
async function sessionSummary(t,id,q=db){
  const by_method=await q.many(`SELECT method,sum(amount)::int total FROM (
    SELECT p.method,p.amount_cents amount FROM payments p JOIN sales s ON s.id=p.sale_id AND s.tenant_id=p.tenant_id
    WHERE s.tenant_id=$1 AND s.cash_session_id=$2 AND s.status='chiusa'
    UNION ALL SELECT method,-amount_cents FROM sale_refunds WHERE tenant_id=$1 AND cash_session_id=$2) x GROUP BY method`,[t.id,id]);
  const count=await q.one(`SELECT count(*)::int n,COALESCE(sum(total_cents),0)::int total FROM sales WHERE tenant_id=$1 AND cash_session_id=$2 AND status='chiusa'`,[t.id,id]);
  const returned=await q.one('SELECT COALESCE(sum(amount_cents),0)::int total FROM sale_refunds WHERE tenant_id=$1 AND cash_session_id=$2',[t.id,id]);
  const movements=await q.many(`SELECT m.*,u.display_name,u.username FROM cash_movements m LEFT JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=$1 AND m.cash_session_id=$2 ORDER BY m.id`,[t.id,id]);
  const s=await q.one('SELECT * FROM cash_sessions WHERE tenant_id=$1 AND id=$2',[t.id,id]);
  const legacy=await q.one(`SELECT COALESCE(sum(amount_cents),0)::int total FROM expenses WHERE tenant_id=$1 AND method='contanti'
    AND cash_movement_id IS NULL AND created_at >= $2 AND created_at <= COALESCE($3::timestamptz,now())`,[t.id,s.opened_at,s.closed_at]);
  const cash=(by_method.find(m=>m.method==='contanti')||{total:0}).total;
  const delta=movements.filter(m=>m.kind!=='rimborso').reduce((n,m)=>n+(m.kind==='versamento'?m.amount_cents:-m.amount_cents),0);
  return {by_method,sales:count.n,total_cents:count.total-returned.total,refund_cents:returned.total,movements,
    legacy_expense_cents:legacy.total,expected_cents:s.opening_cents+cash+delta-legacy.total};
}
module.exports={openSessionId,sessionSummary};
