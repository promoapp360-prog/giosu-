'use strict';
const db = require('./db');
const booking = require('./booking');
const notifications = require('./notifications');
const U = require('./util');
const H = require('./http');
const { preferredTimes } = require('./waitlist-preferences');

function localSlot(startsAt) {
  const parts = U.localParts(new Date(startsAt));
  return { date: parts.date, time: parts.time };
}

function withinPreference(notes, time) {
  const preferred = preferredTimes(notes);
  if (!preferred) return false;
  const minute = U.toMin(time);
  return minute >= U.toMin(preferred.from) && minute <= U.toMin(preferred.to);
}

async function invitationFor(tenant, waitlist, startsAt, staffId, send = notifications.sendWaitlistInvite) {
  const config = notifications.waitlistInviteConfig();
  if (!config.enabled) return { status: 'non_configurato', missing: config.missing };

  const { date, time } = localSlot(startsAt);
  if (waitlist.date_from > date || waitlist.date_to < date ||
      (waitlist.staff_id && waitlist.staff_id !== staffId) || !withinPreference(waitlist.notes, time)) {
    return { status: 'non_compatibile' };
  }
  if (!Array.isArray(waitlist.service_ids) || !waitlist.service_ids.length) return { status: 'non_compatibile' };

  const av = await booking.availability(tenant, {
    date, serviceIds: waitlist.service_ids, staffId, publicMode: true,
  });
  const slot = av.slots.find(item => item.time === time && item.staff_ids.includes(staffId));
  if (!slot) return { status: 'non_disponibile' };
  const services = await db.many('SELECT name FROM services WHERE tenant_id=$1 AND id=ANY($2::int[]) ORDER BY array_position($2::int[],id)',
    [tenant.id, waitlist.service_ids]);
  const staff = await db.one('SELECT name FROM staff WHERE tenant_id=$1 AND id=$2 AND active AND online_bookable',
    [tenant.id, staffId]);
  const customer = await db.one('SELECT * FROM customers WHERE tenant_id=$1 AND id=$2 AND NOT anonymized',
    [tenant.id, waitlist.customer_id]);
  if (!customer || !customer.email || !staff || services.length !== waitlist.service_ids.length) {
    return { status: 'senza_recapito' };
  }

  const token = U.token(32);
  const expiresAt = new Date(Date.now() + config.ttlMinutes * 60000);
  let invite;
  try {
    invite = await db.tx(async c => {
      const current = await c.one(`SELECT id FROM waitlist WHERE tenant_id=$1 AND id=$2 AND status='attesa' FOR UPDATE`,
        [tenant.id, waitlist.id]);
      if (!current) return null;
      const prior = await c.one(`SELECT id FROM waitlist_invites
        WHERE tenant_id=$1 AND waitlist_id=$2 AND slot_starts_at=$3 AND staff_id=$4`,
      [tenant.id, waitlist.id, startsAt, staffId]);
      if (prior) return null;
      return c.one(`INSERT INTO waitlist_invites
        (tenant_id,waitlist_id,token_hash,slot_starts_at,staff_id,expires_at)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenant.id, waitlist.id, U.sha256(token), startsAt, staffId, expiresAt]);
    });
  } catch (e) {
    if (e.code === '23505') return { status: 'duplicato' };
    throw e;
  }
  if (!invite) return { status: 'duplicato' };

  const sent = await send(tenant, {
    customer, token, date: U.fmtDateIt(new Date(startsAt)), time: U.fmtTimeIt(new Date(startsAt)),
    services: services.map(item => item.name), staff: staff.name, expiresAt,
  });
  await db.tx(async c => {
    await c.query(`INSERT INTO notification_log
      (tenant_id,customer_id,template_key,channel,to_addr,subject,body,status,error)
      VALUES($1,$2,'waitlist_invitation','email',$3,$4,$5,$6,$7)`,
    [tenant.id, customer.id, customer.email, 'Conferma posto lista d’attesa',
      `Invito ${date} ${time}`, sent.status, sent.error || null]);
    if (sent.status === 'inviato') {
      await c.query(`UPDATE waitlist_invites SET sent_at=now() WHERE tenant_id=$1 AND id=$2 AND status='pending'`,
        [tenant.id, invite.id]);
      await c.query(`UPDATE waitlist SET status='avvisato',notified_at=now()
        WHERE tenant_id=$1 AND id=$2 AND status='attesa'`, [tenant.id, waitlist.id]);
    } else {
      await c.query(`UPDATE waitlist_invites SET status='failed' WHERE tenant_id=$1 AND id=$2 AND status='pending'`,
        [tenant.id, invite.id]);
    }
  });
  return sent;
}

async function publicView(tenant, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 64) throw H.notFound('Invito non trovato');
  const row = await db.one(`SELECT i.*,w.service_ids,c.first_name
    FROM waitlist_invites i
    JOIN waitlist w ON w.tenant_id=i.tenant_id AND w.id=i.waitlist_id
    JOIN customers c ON c.tenant_id=w.tenant_id AND c.id=w.customer_id
    WHERE i.tenant_id=$1 AND i.token_hash=$2`,
  [tenant.id, U.sha256(token)]);
  if (!row) throw H.notFound('Invito non trovato');
  const { date, time } = localSlot(row.slot_starts_at);
  const services = await db.many('SELECT name FROM services WHERE tenant_id=$1 AND id=ANY($2::int[]) ORDER BY array_position($2::int[],id)',
    [tenant.id, row.service_ids]);
  const staff = await db.one('SELECT name FROM staff WHERE tenant_id=$1 AND id=$2', [tenant.id, row.staff_id]);
  const status = row.status === 'pending' && new Date(row.expires_at) <= new Date() ? 'expired' : row.status;
  let appointment = null;
  if (status === 'accepted' && row.appointment_id) {
    appointment = await db.one(`SELECT manage_token FROM appointments WHERE tenant_id=$1 AND id=$2`,
      [tenant.id, row.appointment_id]);
  }
  return {
    status, first_name: row.first_name, date, time,
    services: services.map(item => item.name), staff: staff && staff.name,
    expires_at: row.expires_at, appointment_token: appointment && appointment.manage_token,
  };
}

async function accept(tenant, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 64) throw H.notFound('Invito non trovato');
  const result = await db.tx(async c => {
    const invite = await c.one(`SELECT * FROM waitlist_invites
      WHERE tenant_id=$1 AND token_hash=$2 FOR UPDATE`, [tenant.id, U.sha256(token)]);
    if (!invite) throw H.notFound('Invito non trovato');
    if (invite.status === 'accepted' && invite.appointment_id) {
      const appointment = await c.one('SELECT * FROM appointments WHERE tenant_id=$1 AND id=$2',
        [tenant.id, invite.appointment_id]);
      return { status: 'accepted', appointment, created: false };
    }
    if (invite.status !== 'pending') return { status: invite.status, slot: invite };
    if (new Date(invite.expires_at) <= new Date()) {
      await c.query(`UPDATE waitlist_invites SET status='expired',responded_at=now() WHERE id=$1`, [invite.id]);
      await c.query(`UPDATE waitlist SET status='attesa' WHERE tenant_id=$1 AND id=$2 AND status='avvisato'`,
        [tenant.id, invite.waitlist_id]);
      return { status: 'expired', slot: invite };
    }

    const waitlist = await c.one(`SELECT * FROM waitlist
      WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenant.id, invite.waitlist_id]);
    if (!waitlist || !['attesa', 'avvisato'].includes(waitlist.status)) {
      await c.query(`UPDATE waitlist_invites SET status='unavailable',responded_at=now() WHERE id=$1`, [invite.id]);
      return { status: 'unavailable', slot: invite };
    }
    const { date, time } = localSlot(invite.slot_starts_at);
    const compatible = waitlist.date_from <= date && waitlist.date_to >= date &&
      (!waitlist.staff_id || waitlist.staff_id === invite.staff_id) &&
      withinPreference(waitlist.notes, time) && waitlist.service_ids.length > 0;
    if (!compatible) {
      await c.query(`UPDATE waitlist_invites SET status='unavailable',responded_at=now() WHERE id=$1`, [invite.id]);
      await c.query(`UPDATE waitlist SET status='attesa' WHERE tenant_id=$1 AND id=$2`,
        [tenant.id, waitlist.id]);
      return { status: 'unavailable', slot: invite };
    }

    let appointment;
    try {
      appointment = await booking.createAppointment({
        tenant, date, time, serviceIds: waitlist.service_ids, staffId: invite.staff_id,
        customerId: waitlist.customer_id, publicMode: true, status: 'confermato', client: c,
      });
    } catch (e) {
      if (![400, 409].includes(e.status)) throw e;
      await c.query(`UPDATE waitlist_invites SET status='unavailable',responded_at=now() WHERE id=$1`, [invite.id]);
      await c.query(`UPDATE waitlist SET status='attesa' WHERE tenant_id=$1 AND id=$2`,
        [tenant.id, waitlist.id]);
      return { status: 'unavailable', slot: invite };
    }
    await c.query(`UPDATE waitlist_invites SET status='accepted',appointment_id=$3,responded_at=now()
      WHERE tenant_id=$1 AND id=$2 AND status='pending'`, [tenant.id, invite.id, appointment.id]);
    await c.query(`UPDATE waitlist SET status='prenotato' WHERE tenant_id=$1 AND id=$2`,
      [tenant.id, waitlist.id]);
    return { status: 'accepted', appointment, created: true };
  });

  if (result.status === 'expired') {
    const hooks = require('./hooks');
    hooks.offerToWaitlist(tenant, { starts_at: result.slot.slot_starts_at, staff_id: result.slot.staff_id })
      .catch(() => {});
    throw H.conflict('Questo invito è scaduto. Il posto non è stato prenotato.');
  }
  if (result.status !== 'accepted' || !result.appointment) {
    throw H.conflict('Il posto non è più disponibile. Non è stato creato alcun appuntamento.');
  }
  if (result.created) require('./hooks').onCreated(tenant, result.appointment);
  const items = await db.many('SELECT name, price_cents FROM appointment_services WHERE tenant_id=$1 AND appointment_id=$2 ORDER BY sort',
    [tenant.id, result.appointment.id]);
  const staff = await db.one('SELECT name FROM staff WHERE tenant_id=$1 AND id=$2',
    [tenant.id, result.appointment.staff_id]);
  return {
    ok: true, status: 'accepted', token: result.appointment.manage_token,
    date: localSlot(result.appointment.starts_at).date,
    time: localSlot(result.appointment.starts_at).time,
    services: items, staff: staff && staff.name,
  };
}

async function expirePending(tenant) {
  const expired = await db.tx(async c => {
    const rows = await c.many(`UPDATE waitlist_invites SET status='expired',responded_at=now()
      WHERE tenant_id=$1 AND status='pending' AND expires_at<=now()
      RETURNING waitlist_id,slot_starts_at,staff_id`, [tenant.id]);
    for (const row of rows) {
      await c.query(`UPDATE waitlist SET status='attesa'
        WHERE tenant_id=$1 AND id=$2 AND status='avvisato'`, [tenant.id, row.waitlist_id]);
    }
    return rows;
  });
  if (expired.length) {
    const hooks = require('./hooks');
    for (const row of expired) {
      await hooks.offerToWaitlist(tenant, { starts_at: row.slot_starts_at, staff_id: row.staff_id });
    }
  }
  return expired.length;
}

module.exports = { invitationFor, publicView, accept, expirePending, localSlot, withinPreference };
