'use strict';
const H = require('./http');
const U = require('./util');

const TERMINAL = ['completato', 'assente', 'cancellato'];
const ownCalendar = u => ['base', 'operator'].includes(u?.role);
const financial = u => ['admin', 'manager', 'receptionist'].includes(u?.role);
const owner = u => ['admin', 'manager'].includes(u?.role);
const editable = a => !TERMINAL.includes(a.status);
function assertScope(user, a, write = false) {
  if (!user) throw new H.HttpError(401, 'Accesso richiesto');
   const assigned=a.assigned_staff_ids||[a.staff_id];
   if (ownCalendar(user) && (!user.staff_id || !assigned.includes(user.staff_id))) throw H.notFound('Appuntamento non trovato');
  if (write && user.role === 'base') throw H.forbidden();
   if(write&&ownCalendar(user)&&assigned.some(id=>id!==user.staff_id))throw H.forbidden('Appuntamento condiviso: le modifiche complete spettano alla Reception o al Proprietario');
}
function assertMutable(a) {
  if (!editable(a)) throw H.conflict('Appuntamento definitivo: è consentito solo aggiungere una nota o una rettifica finanziaria autorizzata.');
}
function assertCheckout(a) {
  assertMutable(a);
  if (U.localParts(new Date(a.starts_at)).date > U.addDays(U.todayLocal(), 1)) throw H.bad('Puoi completare solo appuntamenti di oggi, passati o di domani.');
}
function assertTransition(a, next) {
  assertMutable(a);
  if (next === 'completato') throw H.bad('Per completare l’appuntamento apri il checkout e registra il pagamento.');
  if (next === 'assente' && U.localParts(new Date(a.starts_at)).date > U.todayLocal()) throw H.bad('Un appuntamento futuro non può essere segnato come non presentato.');
}
// DTO espliciti: mai affidarsi ai campi nascosti dall'interfaccia.
function appointment(user, a) {
  if (!a) return a;
  if(ownCalendar(user)&&a.assigned_staff_ids?.length){
    const rows=(a.services||[]).filter(s=>s.staff_id===user.staff_id);
    if(rows.length)a={...a,staff_id:user.staff_id,staff_name:rows[0].staff_name||a.staff_name,
      starts_at:new Date(Math.min(...rows.map(s=>+new Date(s.starts_at)))).toISOString(),
      ends_at:new Date(Math.max(...rows.map(s=>+new Date(s.ends_at)))).toISOString(),services:rows,
      shared_readonly:a.assigned_staff_ids.some(id=>id!==user.staff_id)};
    const {assigned_staff_ids,...safe}=a;a=safe;
  }
  if (user.role === 'base') return {
    id: a.id, staff_id: a.staff_id, staff_name: a.staff_name, staff_color: a.staff_color,
    starts_at: a.starts_at, ends_at: a.ends_at, status: a.status, version: a.version,
    services: [], first_name: 'Occupato', last_name: '', recurrence_group: a.recurrence_group,
  };
  if (!financial(user)) {
    const { email, total_cents, paid_cents, refunded_cents, sale_id, transactions, is_paid,manage_token, manage_url, wa_link,
      customer_profile_notes, customer_profile_preferences, customer_notes, created_by, ...safe } = a;
    return { ...safe, services: (a.services || []).map(({ price_cents, ...s }) => s) };
  }
  const { manage_token, ...safe } = a;
  return safe;
}
function catalog(user, row) {
  if (financial(user)) return row;
  const { price_cents, price_from, cost_cents, commission_pct, operator_prices, ...safe } = row;
  return {...safe,operator_price_staff_ids:(operator_prices||[]).map(p=>p.staff_id)};
}
function assertDailySale(user, sale) {
  if (!owner(user) && U.localParts(new Date(sale.closed_at || sale.created_at)).date !== U.todayLocal())
    throw H.forbidden('La Reception può consultare e gestire soltanto la cassa del giorno.');
}
module.exports = { TERMINAL, ownCalendar, financial, owner, editable, assertScope, assertMutable, assertCheckout, assertTransition, appointment, catalog, assertDailySale };
