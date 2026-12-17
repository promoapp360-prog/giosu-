'use strict';
const db = require('./db'), H = require('./http'), U = require('./util'), booking = require('./booking'), access = require('./customer-access');
async function create(req, b, customer, staffId) {
  access.requireMail();
  const session = await access.current(req);
  if (session?.account_id && session.email !== customer.email) throw H.bad('Usa l’email del tuo account oppure esci per prenotare come ospite');
  const key = U.str(b.request_key, { required: true, max: 80, name: 'Identificativo richiesta' });
  if (!/^[\w-]{16,80}$/.test(key)) throw H.bad('Identificativo richiesta non valido');
  const ids = b.services.map(v => U.int(v, { min: 1 }));
  const data = { date: b.date, time: b.time, services: ids, staff_id: staffId, customer,
    notes: U.str(b.notes, { max: 500 }), account_id: session?.account_id || null };
  const hash = U.sha256(JSON.stringify(data));
  return db.tx(async q => {
    await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`public-book:${req.tenant.id}:${key}`]);
    const existing = await q.one('SELECT * FROM customer_booking_access WHERE tenant_id=$1 AND request_key=$2', [req.tenant.id, key]);
    if (existing) {
      if (existing.request_hash !== hash) throw H.conflict('Questa richiesta è già stata usata. Aggiorna la pagina.');
      return { appointment: await q.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2', [req.tenant.id, existing.appointment_id]), access: existing, repeated: true };
    }
    // Il modulo pubblico non deve sovrascrivere recapiti o consensi di una scheda importata.
    await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`public-client:${req.tenant.id}:${customer.email}`]);
    const matches = await q.many(`SELECT id FROM customers WHERE tenant_id=$1 AND NOT anonymized
      AND lower(email)=$2 AND lower(first_name)=lower($3) AND lower(COALESCE(last_name,''))=lower($4)
      AND phone_norm=$5 ORDER BY id LIMIT 2`, [req.tenant.id, customer.email, customer.first_name, customer.last_name, U.normPhone(customer.phone)]);
    let customerId = matches.length === 1 ? matches[0].id : null;
    if (!customerId) {
      const c = await q.one(`INSERT INTO customers(tenant_id,first_name,last_name,phone,phone_norm,email,consent_privacy,consent_marketing,consent_updated_at,audience)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,now(),$9) RETURNING id`, [req.tenant.id, customer.first_name, customer.last_name, customer.phone,
        U.normPhone(customer.phone), customer.email, customer.consent_privacy, customer.consent_marketing, customer.audience]);
      customerId = c.id;
    }
    const requestedStaff = b.requested_staff !== undefined ? Boolean(b.requested_staff) : Boolean(staffId);
    const appointment = await booking.createAppointment({ tenant: req.tenant, date: data.date, time: data.time, serviceIds: ids, staffId,
      customerId, notes: data.notes, requestedStaff, publicMode: true, client: q });
    const grant = await access.attachBooking(q, req.tenant, appointment, customer.email, data.account_id, { key, hash });
    return { appointment, access: grant, repeated: false };
  });
}
module.exports = { create };
