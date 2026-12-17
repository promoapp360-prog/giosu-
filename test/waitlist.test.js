'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { preferenceNotes, preferredTimes } = require('../server/lib/waitlist-preferences');

test('waitlist preserves exact or flexible times in the existing notes', () => {
  assert.equal(preferenceNotes('10:30', '', ''), 'Orario richiesto: 10:30 - 10:30');
  assert.equal(preferenceNotes('10:30', '12:00', 'Preferisco la mattina'),
    'Orario richiesto: 10:30 - 12:00\nPreferisco la mattina');
  assert.deepEqual(preferredTimes('Orario richiesto: 10:30 - 12:00\nEmail per la richiesta: test@example.invalid'),
    { from: '10:30', to: '12:00' });
  assert.equal(preferenceNotes(null, null, 'Richiesta generica'), 'Richiesta generica');
  assert.equal(preferredTimes('Richiesta generica'), null);
});

test('waitlist rejects reversed ranges, invalid times and oversized notes', () => {
  for (const [from, to] of [['12:00', '10:00'], ['25:00', '26:00'], ['', '10:00'], ['9:00', '10:00']]) {
    assert.throws(() => preferenceNotes(from, to, ''), { status: 400 });
  }
  assert.throws(() => preferenceNotes('10:00', '11:00', 'x'.repeat(401)), { status: 400 });
});

// Opt-in, non-destructive integration test. Everything, including the isolated
// salon, is rolled back; never point TEST_DATABASE_URL at a user's real data.
test('waitlist API saves day/time, deduplicates requests and validates tenant ownership', {
  skip: process.env.RUN_WAITLIST_DB_TEST !== '1',
}, async () => {
  const { randomUUID } = require('node:crypto');
  const { Readable } = require('node:stream');
  const db = require('../server/lib/db');
  const { Router } = require('../server/lib/http');
  const { hydrate } = require('../server/lib/tenant');
  const U = require('../server/lib/util');
  const client = await db.pool.connect();
  const original = { query: db.query, one: db.one, many: db.many, tx: db.tx };
  const q = {
    query: (sql, params) => client.query(sql, params),
    one: async (sql, params) => (await client.query(sql, params)).rows[0] || null,
    many: async (sql, params) => (await client.query(sql, params)).rows,
  };
  await client.query('BEGIN');
  try {
    Object.assign(db, q, { tx: fn => fn(q) });
    const salon = await q.one('INSERT INTO tenants(slug, name, settings) VALUES ($1,$2,$3) RETURNING *',
      [`waitlist-check-${randomUUID()}`, 'Verifica isolata', {
        hours: { 0: [], 1: [], 2: [['08:30', '19:00']], 3: [['08:30', '19:00']], 4: [['08:30', '19:00']], 5: [['08:30', '19:00']], 6: [['08:30', '19:00']] },
      }]);
    const t = hydrate(salon);
    const staff = await q.one('INSERT INTO staff(tenant_id,name) VALUES ($1,$2) RETURNING id', [t.id, 'Operatore test']);
    const service = await q.one('INSERT INTO services(tenant_id,audience,name,duration_min) VALUES ($1,$2,$3,$4) RETURNING id',
      [t.id, 'donna', 'Servizio test', 30]);
    let date = U.addDays(U.todayLocal(), 1);
    while (U.weekdayOf(date) !== 2) date = U.addDays(date, 1);
    // No free time that day: the request must still be accepted.
    await q.query('INSERT INTO absences(tenant_id,staff_id,starts_at,ends_at) VALUES ($1,$2,$3,$4)',
      [t.id, staff.id, U.localToUtc(date, '00:00'), U.localToUtc(U.addDays(date, 1), '00:00')]);
    const router = new Router();
    require('../server/routes/public-api')(router);
    let requestNumber = 0;
    async function request(method, path, body, tenant = t, query = {}) {
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
      Object.assign(req, { ip: `isolated-waitlist-${requestNumber++}`, tenant, query });
      return router.match(method, path).handlers[0](req, {});
    }
    const days = await request('GET', '/api/public/days', null, t, { from: date, days: 7, services: String(service.id), staff: String(staff.id) });
    assert.equal(days.days[0].available, 0);
    assert.equal(days.days[0].closed, false);
    assert.equal(days.days.find(d => U.weekdayOf(d.date) === 0).closed, true);
    const salonClosed=U.addDays(date,10);
    await q.query('INSERT INTO absences(tenant_id,staff_id,kind,starts_at,ends_at) VALUES ($1,NULL,$2,$3,$4)',
      [t.id,'chiusura',U.localToUtc(salonClosed,'00:00'),U.localToUtc(U.addDays(salonClosed,1),'00:00')]);
    const closureDays=await request('GET','/api/public/days',null,t,{from:salonClosed,days:1,services:String(service.id),staff:String(staff.id)});
    assert.equal(closureDays.days[0].available,0);
    assert.equal(closureDays.days[0].closed,true);
    const data = { first_name: 'Verifica', last_name: 'Isolata', phone: '+390000000000', email: 'waitlist-test@example.invalid',
      consent_privacy: true, services: [service.id], staff_id: staff.id,
      date_from: date, date_to: date, time_from: '10:30', time_to: '12:00' };
    const first = await request('POST', '/api/public/waitlist', data);
    const saved = await q.one('SELECT * FROM waitlist WHERE id=$1 AND tenant_id=$2', [first.id, t.id]);
    assert.equal(saved.date_from, date);
    assert.equal(saved.date_to, date);
    assert.equal(saved.status, 'attesa');
    assert.equal(saved.staff_id, staff.id);
    assert.deepEqual(saved.service_ids, [service.id]);
    assert.deepEqual(preferredTimes(saved.notes), { from: '10:30', to: '12:00' });
    assert.match(saved.notes, /Email per la richiesta: waitlist-test@example.invalid/);
    const duplicate = await request('POST', '/api/public/waitlist', data);
    assert.equal(duplicate.id, first.id);
    assert.equal((await q.one('SELECT count(*)::int AS n FROM waitlist WHERE tenant_id=$1', [t.id])).n, 1);
    for (const change of [
      { consent_privacy: false }, { email: '' }, { time_to: '09:00' },
      { date_from: U.addDays(U.todayLocal(), -1) }, { date_to: U.addDays(U.todayLocal(), 61) },
      { services: [] }, { staff_id: 2147483647 }, { services: [2147483647] },
    ]) await assert.rejects(request('POST', '/api/public/waitlist', { ...data, ...change }), error => [400, 403].includes(error.status));
    await assert.rejects(request('POST', '/api/public/waitlist', data, { ...t, modules: { ...t.modules, waitlist: false } }), { status: 403 });
    assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n, 0);
    assert.equal((await q.one('SELECT count(*)::int AS n FROM notification_log WHERE tenant_id=$1', [t.id])).n, 0);

    // Invitation path is exercised with synthetic rows and a fake email sender.
    // No provider request is made; the enclosing transaction is rolled back.
    const openDate = U.addDays(date, 1);
    const slotTime = '10:30';
    const waiting = await q.one(`INSERT INTO waitlist
      (tenant_id,customer_id,service_ids,staff_id,date_from,date_to,notes)
      VALUES($1,$2,$3,$4,$5,$5,$6) RETURNING *`,
    [t.id, saved.customer_id, [service.id], staff.id, openDate,
      `Orario richiesto: ${slotTime} - ${slotTime}\nEmail per la richiesta: waitlist-test@example.invalid`]);
    const booking = require('../server/lib/booking');
    const appointment = await booking.createAppointment({
      tenant: t, date: openDate, time: slotTime, serviceIds: [service.id],
      staffId: staff.id, customerId: saved.customer_id, ignoreAbsences: true,
    });
    await booking.setStatus(t, appointment.id, 'cancellato');

    const envKeys = [
      'GMAIL_ENABLED', 'RESEND_API_KEY', 'WAITLIST_INVITES_ENABLED', 'WAITLIST_INVITE_PROVIDER',
      'WAITLIST_INVITE_EMAIL_FROM', 'WAITLIST_INVITE_TTL_MIN',
      'WAITLIST_INVITE_PRIORITY', 'PUBLIC_BASE_URL',
    ];
    const oldEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    const notifications = require('../server/lib/notifications');
    const oldSend = notifications.sendWaitlistInvite;
    const invitations = require('../server/lib/waitlist-invitations');
    let emailPayload;
    try {
      notifications.sendWaitlistInvite = async (_tenant, payload) => {
        emailPayload = payload;
        return { status: 'inviato' };
      };
      process.env.GMAIL_ENABLED = 'false';
      process.env.WAITLIST_INVITES_ENABLED = 'false';
      const disabled = await invitations.invitationFor(t, waiting, appointment.starts_at, staff.id);
      assert.equal(disabled.status, 'non_configurato');
      assert.equal(emailPayload, undefined);
      assert.equal((await q.one('SELECT count(*)::int AS n FROM waitlist_invites WHERE tenant_id=$1', [t.id])).n, 0);

      Object.assign(process.env, {
        RESEND_API_KEY: 'synthetic-test-key',
        WAITLIST_INVITES_ENABLED: 'true',
        WAITLIST_INVITE_PROVIDER: 'resend',
        WAITLIST_INVITE_EMAIL_FROM: 'salone@example.invalid',
        WAITLIST_INVITE_TTL_MIN: '120',
        WAITLIST_INVITE_PRIORITY: 'fifo',
        PUBLIC_BASE_URL: 'https://salone.example.invalid',
      });
      const hooks = require('../server/lib/hooks');
      const router = new Router();
      require('../server/routes/public-api')(router);
      let requestNumber = 0;
      async function inviteRequest(method, path, body) {
        const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
        Object.assign(req, { ip: `waitlist-invite-${requestNumber++}`, tenant: t });
        const route = router.match(method, path);
        assert.ok(route);
        req.params = route.params;
        return route.handlers[0](req, {});
      }
      const beforeOffer = (await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n;
      await hooks.offerToWaitlist(t, appointment);
      assert.equal(emailPayload.customer.id, saved.customer_id);
      assert.equal((await q.one('SELECT status FROM waitlist WHERE id=$1', [waiting.id])).status, 'avvisato');
      const invitation = await q.one('SELECT * FROM waitlist_invites WHERE tenant_id=$1 AND waitlist_id=$2',
        [t.id, waiting.id]);
      assert.ok(invitation);
      assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n, beforeOffer);

      const invitePath = `/api/public/waitlist-invite/${emailPayload.token}`;
      const preview = await inviteRequest('GET', invitePath);
      assert.equal(preview.status, 'pending');
      assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n, beforeOffer);
      await assert.rejects(inviteRequest('POST', `${invitePath}/accept`, { confirm: false }), { status: 400 });
      assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n, beforeOffer);
      const accepted = await inviteRequest('POST', `${invitePath}/accept`, { confirm: true });
      assert.equal(accepted.status, 'accepted');
      assert.equal((await q.one('SELECT status FROM waitlist WHERE id=$1', [waiting.id])).status, 'prenotato');
      const appointmentCount = (await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n;
      assert.equal(appointmentCount, beforeOffer + 1);
      const duplicateAccept = await inviteRequest('POST', `${invitePath}/accept`, { confirm: true });
      assert.equal(duplicateAccept.token, accepted.token);
      assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n, appointmentCount);

      const occupiedDate = U.addDays(openDate, 1);
      const nextWaiting = await q.one(`INSERT INTO waitlist
        (tenant_id,customer_id,service_ids,staff_id,date_from,date_to,notes)
        VALUES($1,$2,$3,$4,$5,$5,$6) RETURNING *`,
      [t.id, saved.customer_id, [service.id], staff.id, occupiedDate,
        `Orario richiesto: ${slotTime} - ${slotTime}\nEmail per la richiesta: waitlist-test@example.invalid`]);
      const freed = await booking.createAppointment({
        tenant: t, date: occupiedDate, time: slotTime, serviceIds: [service.id],
        staffId: staff.id, customerId: saved.customer_id, ignoreAbsences: true,
      });
      await booking.setStatus(t, freed.id, 'cancellato');
      await hooks.offerToWaitlist(t, freed);
      const staleToken = emailPayload.token;
      const stalePath = `/api/public/waitlist-invite/${staleToken}`;
      const competing = await booking.createAppointment({
        tenant: t, date: occupiedDate, time: slotTime, serviceIds: [service.id],
        staffId: staff.id, customerId: saved.customer_id, ignoreAbsences: true,
      });
      const beforeRejectedAccept = (await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n;
      await assert.rejects(inviteRequest('POST', `${stalePath}/accept`, { confirm: true }), { status: 409 });
      assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1', [t.id])).n, beforeRejectedAccept);
      assert.equal((await q.one('SELECT status FROM waitlist WHERE id=$1', [nextWaiting.id])).status, 'attesa');
      assert.ok(competing.id);
      assert.equal((await inviteRequest('GET', stalePath)).status, 'unavailable');

      const expiryDate = U.addDays(occupiedDate, 1);
      const firstAfterExpiry = await q.one(`INSERT INTO waitlist
        (tenant_id,customer_id,service_ids,staff_id,date_from,date_to,notes)
        VALUES($1,$2,$3,$4,$5,$5,$6) RETURNING *`,
      [t.id, saved.customer_id, [service.id], staff.id, expiryDate,
        `Orario richiesto: ${slotTime} - ${slotTime}\nEmail per la richiesta: waitlist-test@example.invalid`]);
      const secondAfterExpiry = await q.one(`INSERT INTO waitlist
        (tenant_id,customer_id,service_ids,staff_id,date_from,date_to,notes)
        VALUES($1,$2,$3,$4,$5,$5,$6) RETURNING *`,
      [t.id, saved.customer_id, [service.id], staff.id, expiryDate,
        `Orario richiesto: ${slotTime} - ${slotTime}\nEmail per la richiesta: waitlist-test@example.invalid`]);
      const expirySlot = await booking.createAppointment({
        tenant: t, date: expiryDate, time: slotTime, serviceIds: [service.id],
        staffId: staff.id, customerId: saved.customer_id, ignoreAbsences: true,
      });
      await booking.setStatus(t, expirySlot.id, 'cancellato');
      await hooks.offerToWaitlist(t, expirySlot);
      const firstToken = emailPayload.token;
      await q.query(`UPDATE waitlist_invites SET expires_at=now()-interval '1 minute'
        WHERE tenant_id=$1 AND waitlist_id=$2 AND status='pending'`, [t.id, firstAfterExpiry.id]);
      assert.equal(await invitations.expirePending(t), 1);
      assert.notEqual(emailPayload.token, firstToken);
      assert.equal((await q.one('SELECT status FROM waitlist WHERE id=$1', [firstAfterExpiry.id])).status, 'attesa');
      assert.equal((await q.one('SELECT status FROM waitlist WHERE id=$1', [secondAfterExpiry.id])).status, 'avvisato');
      assert.equal((await q.one('SELECT count(*)::int AS n FROM appointments WHERE tenant_id=$1 AND status<>\'cancellato\'', [t.id])).n, 2);
    } finally {
      notifications.sendWaitlistInvite = oldSend;
      for (const key of envKeys) {
        if (oldEnv[key] === undefined) delete process.env[key];
        else process.env[key] = oldEnv[key];
      }
    }
  } finally {
    Object.assign(db, original);
    await client.query('ROLLBACK');
    client.release();
    await db.pool.end();
  }
});
