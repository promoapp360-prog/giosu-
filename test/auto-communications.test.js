'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

test('soglie promemoria 24h e 2h evitano invii retroattivi per prenotazioni tardive', () => {
  const script = `
    const assert = require('node:assert/strict');
    require.cache[require.resolve('./server/lib/db')] = { exports: {} };
    const booking = require('./server/lib/booking');
    const tenant = { settings: { notifications: { reminder_hours: 24 } } };
    const now = Date.now();
    const far = booking.initialReminderMarks(tenant, new Date(now + 48 * 3600000));
    assert.equal(far.reminderSentAt, null);
    assert.equal(far.reminder2hSentAt, null);
    const mid = booking.initialReminderMarks(tenant, new Date(now + 10 * 3600000));
    assert.ok(mid.reminderSentAt instanceof Date);
    assert.equal(mid.reminder2hSentAt, null);
    const late = booking.initialReminderMarks(tenant, new Date(now + 1 * 3600000));
    assert.ok(late.reminderSentAt instanceof Date);
    assert.ok(late.reminder2hSentAt instanceof Date);
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('scheduler invia promemoria 24h e 2h separatamente senza duplicati e senza invii reali', () => {
  const script = `
    const assert = require('node:assert/strict');
    const now = Date.now();
    const appts = [
      { id: 101, tenant_id: 1, customer_id: 10, staff_id: 1, status: 'confermato', is_demo: false, starts_at: new Date(now + 12 * 3600000), reminder_sent_at: null, reminder_2h_sent_at: null },
      { id: 102, tenant_id: 1, customer_id: 11, staff_id: 1, status: 'confermato', is_demo: false, starts_at: new Date(now + 90 * 60000), reminder_sent_at: new Date(now - 3600000), reminder_2h_sent_at: null },
    ];
    const sent = [];
    const fakeDb = {
      async many(sql) {
        if (sql.includes('SELECT id FROM tenants')) return [{ id: 1 }];
        if (sql.includes('a.reminder_sent_at IS NULL')) return appts.filter(a => !a.reminder_sent_at && a.starts_at > new Date(Date.now() + 2 * 3600000));
        if (sql.includes('a.reminder_2h_sent_at IS NULL')) return appts.filter(a => !a.reminder_2h_sent_at && a.starts_at <= new Date(Date.now() + 2 * 3600000));
        return [];
      },
      async one(sql, params) {
        if (sql.includes('SET reminder_sent_at=now()')) {
          const a = appts.find(x => x.id === params[0] && !x.reminder_sent_at);
          if (!a) return null;
          a.reminder_sent_at = new Date();
          return { id: a.id };
        }
        if (sql.includes('SET reminder_2h_sent_at=now()')) {
          const a = appts.find(x => x.id === params[0] && !x.reminder_2h_sent_at);
          if (!a) return null;
          a.reminder_2h_sent_at = new Date();
          return { id: a.id };
        }
        if (sql.includes('FROM customers')) return { id: params[0], first_name: 'Cliente', email: 'cliente@example.invalid' };
        return null;
      },
      async query() { return { rows: [] }; },
    };
    require.cache[require.resolve('./server/lib/db')] = { exports: fakeDb };
    require.cache[require.resolve('./server/lib/tenant')] = { exports: { async byId() { return { id: 1, settings: { notifications: { email_enabled: true, reminder_hours: 24 }, loyalty: {} }, modules: {} }; } } };
    require.cache[require.resolve('./server/lib/waitlist-invitations')] = { exports: { async expirePending() { return 0; } } };
    require.cache[require.resolve('./server/lib/auth')] = { exports: { async cleanupSessions() {} } };
    require.cache[require.resolve('./server/lib/notifications')] = {
      exports: {
        async notify(t, key, ctx) { sent.push({ key, id: ctx.appointment.id }); return [{ channel: 'email', status: 'inviato' }]; },
      },
    };
    const scheduler = require('./server/lib/scheduler');
    (async () => {
      const first = await scheduler.tick();
      assert.equal(first.processed, 2);
      assert.deepEqual(sent, [{ key: 'reminder', id: 101 }, { key: 'reminder', id: 102 }]);
      const second = await scheduler.tick();
      assert.equal(second.processed, 0);
      assert.equal(sent.length, 2);
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('admin-agenda automatizza tutte le email (anche ricorrenze e copie) e segnala email mancante', () => {
  const script = `
    const assert = require('node:assert/strict');
    const hookCalls = [];
    let nextId = 500;
    const store = new Map();
    const fakeDb = {
      async tx(fn) { return fn(fakeDb); },
      async one(sql, params) {
        if (sql.includes('FROM appointments a')) {
          const id = params[1];
          const row = store.get(id);
          return row ? { ...row } : null;
        }
        return null;
      },
      async many() { return []; },
      async query() { return { rows: [] }; },
    };
    require.cache[require.resolve('./server/lib/db')] = { exports: fakeDb };
    require.cache[require.resolve('./server/lib/hooks')] = {
      exports: {
        onCreated(t, a, opts) { hookCalls.push({ fn: 'onCreated', id: a.id, opts }); },
        onRescheduled(t, a, opts) { hookCalls.push({ fn: 'onRescheduled', id: a.id, opts }); },
        onStatus(t, a, prev, opts) { hookCalls.push({ fn: 'onStatus', id: a.id, prev, opts }); },
        changed() {},
      },
    };
    require.cache[require.resolve('./server/lib/customer-dedupe')] = { exports: { async findPhoneDuplicate() { return null; } } };
    require.cache[require.resolve('./server/lib/booking')] = {
      exports: {
        async createAppointment(opts) {
          const id = ++nextId;
          const row = {
            id, tenant_id: opts.tenant.id, customer_id: opts.customerId || null, staff_id: opts.staffId || 1,
            email: opts.customerId === 1 ? 'cliente@example.invalid' : null,
            first_name: opts.customerId ? 'Anna' : null, last_name: opts.customerId ? 'Rossi' : null,
            starts_at: new Date('2026-12-20T10:00:00Z'), ends_at: new Date('2026-12-20T11:00:00Z'),
            status: opts.status || 'confermato', version: 1, services: [{ service_id: 1, name: 'Piega' }],
            assigned_staff_ids: [1],
          };
          store.set(id, row);
          return row;
        },
        async rescheduleAppointment(t, id) {
          const row = store.get(id);
          row.version++;
          return row;
        },
        async setStatus(t, id, status) {
          const row = store.get(id);
          row.status = status;
          row.version++;
          return row;
        },
        async cancelSeries(t, id) {
          return [...store.values()].filter(r => r.id >= id).map(r => ({ ...r, status: 'cancellato' }));
        },
        async snapshotItems() { return [{ service_id: 1, name: 'Piega', price_cents: 2500, starts_at: new Date('2026-12-20T10:00:00Z'), ends_at: new Date('2026-12-20T11:00:00Z'), staff_id: 1, processing_start_min: 0, processing_min: 0, buffer_min: 0 }]; },
      },
    };
    const routes = {};
    const router = {
      get(p, fn) { routes['GET ' + p] = fn; },
      post(p, fn) { routes['POST ' + p] = fn; },
      patch(p, fn) { routes['PATCH ' + p] = fn; },
      put(p, fn) { routes['PUT ' + p] = fn; },
    };
    require('./server/routes/admin-agenda')(router);
    const H = require('./server/lib/http');
    const makeReq = (body, params = {}) => ({
      tenant: { id: 1, settings: { booking: { slot_step_min: 15 }, hours: {} } },
      user: { id: 1, role: 'admin', username: 'owner' },
      params, ip: '127.0.0.1',
      _body: body,
    });
    H.parseJson = async req => req._body;

    (async () => {
      // 1) Ricorrenza da 3 appuntamenti con email: 3 email automatiche, nessun email_warning
      const resSeries = await routes['POST /api/admin/appointments'](makeReq({
        date: '2026-12-20', time: '10:00', staff_id: 1, customer_id: 1, service_ids: [1],
        repeat: { every_weeks: 1, count: 3 },
      }));
      assert.equal(resSeries.created, 3);
      assert.equal(resSeries.email_warning, undefined);
      assert.equal(hookCalls.filter(c => c.fn === 'onCreated' && c.opts.notify === true).length, 3);

      // 2) Creazione senza email: salva comunque e segnala email_warning
      hookCalls.length = 0;
      const resNoEmail = await routes['POST /api/admin/appointments'](makeReq({
        date: '2026-12-21', time: '10:00', staff_id: 1, customer_id: 2, service_ids: [1],
      }));
      assert.equal(resNoEmail.ok, true);
      assert.match(resNoEmail.email_warning, /senza email cliente/i);
      assert.equal(hookCalls[0].opts.notify, true);

      // 3) Spostamento: invia onRescheduled con notify: true anche senza flag
      hookCalls.length = 0;
      const moved = await routes['PATCH /api/admin/appointments/:id'](makeReq({
        date: '2026-12-22', time: '11:00', version: 1,
      }, { id: String(resNoEmail.appointment.id) }));
      assert.equal(hookCalls[0].fn, 'onRescheduled');
      assert.equal(hookCalls[0].opts.notify, true);
      assert.match(moved.email_warning, /Nessuna email cliente/i);

      // 4) Annullamento anche se il client inviasse notify: false -> sempre notify: true
      hookCalls.length = 0;
      const cancelled = await routes['POST /api/admin/appointments/:id/status'](makeReq({
        status: 'cancellato', version: moved.version, notify: false,
      }, { id: String(resNoEmail.appointment.id) }));
      assert.equal(hookCalls[0].fn, 'onStatus');
      assert.equal(hookCalls[0].opts.notify, true);
      assert.match(cancelled.email_warning, /annullato senza email/i);

      // 5) Rebook: invia onCreated con notify: true
      hookCalls.length = 0;
      const rebooked = await routes['POST /api/admin/appointments/:id/rebook'](makeReq({
        date: '2026-12-23', time: '10:00', staff_id: 1,
      }, { id: String(resSeries.appointment.id) }));
      assert.equal(hookCalls[0].fn, 'onCreated');
      assert.equal(hookCalls[0].opts.notify, true);
      assert.equal(rebooked.email_warning, undefined);
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('prenotazione ospite invia una sola email con conferma dettagliata e codice monouso', () => {
  const script = `
    const assert = require('node:assert/strict');
    process.env.SESSION_SECRET = 'test-secret-only-in-memory';
    const sent = [];
    const fakeDb = {
      async tx(fn) { return fn(fakeDb); },
      async one(sql) {
        if (sql.includes('count(*)')) return { n: 0 };
        return null;
      },
      async query() { return { rows: [] }; },
    };
    require.cache[require.resolve('./server/lib/db')] = { exports: fakeDb };
    require.cache[require.resolve('./server/lib/gmail-mail')] = {
      exports: {
        ready: () => true,
        validAddress: () => true,
        config: () => ({ ready: true, origin: 'https://salone.example.invalid' }),
        async send(t, to, subject, text) { sent.push({ to, subject, text }); return { status: 'inviato' }; },
      },
    };
    require.cache[require.resolve('./server/lib/notifications')] = {
      exports: {
        async appointmentVars() { return { data: '20/12/2026', ora: '10:30', servizi: 'Piega', operatore: 'Maria' }; },
      },
    };
    const access = require('./server/lib/customer-access');
    (async () => {
      const tenant = { id: 1, settings: { brand: { name: 'Giò Parrucchieri' } } };
      await access.bookingCode(tenant, { id: 7, reference: 'REF123456', recipient_email: 'ospite@example.invalid' }, {
        appointment: { id: 99, status: 'confermato' },
      });
      assert.equal(sent.length, 1);
      assert.match(sent[0].subject, /Prenotazione confermata · Giò Parrucchieri/);
      assert.ok(sent[0].text.includes('20/12/2026 alle 10:30'));
      assert.match(sent[0].text, /Servizi: Piega/);
      assert.match(sent[0].text, /Operatore: Maria/);
      assert.match(sent[0].text, /REF123456/);
      assert.match(sent[0].text, /\\d{8}/);
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
