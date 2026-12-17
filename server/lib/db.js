'use strict';
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
const log = require('./log');

// int8 -> number, numeric -> number, date -> stringa 'YYYY-MM-DD' (nessuna conversione di fuso)
types.setTypeParser(20, v => parseInt(v, 10));
types.setTypeParser(1700, v => parseFloat(v));
types.setTypeParser(1082, v => v);

if (!process.env.DATABASE_URL) {
  log.error('DATABASE_URL non impostata. Su Replit apri il pannello "Database" e crea un database PostgreSQL.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: parseInt(process.env.DB_POOL_MAX || '10', 10),
  idleTimeoutMillis: 30000,
});
pool.on && pool.on('error', e => log.error('Errore pool database', e));

async function query(text, params) {
  return pool.query(text, params);
}
async function one(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}
async function many(text, params) {
  const r = await pool.query(text, params);
  return r.rows;
}

// Esegue fn(client) in una transazione; client espone query/one/many.
async function tx(fn) {
  const client = await pool.connect();
  const c = {
    query: (t, p) => client.query(t, p),
    one: async (t, p) => (await client.query(t, p)).rows[0] || null,
    many: async (t, p) => (await client.query(t, p)).rows,
  };
  try {
    await client.query('BEGIN');
    const res = await fn(c);
    await client.query('COMMIT');
    return res;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally {
    client.release();
  }
}

async function migrate() {
  // Publish gestisce lo schema del PostgreSQL Replit in produzione.
  // Il registro delle migrazioni è un dato, quindi non viene sincronizzato
  // insieme alle colonne: non usarlo per rieseguire DDL già applicato da Publish.
  if (process.env.REPLIT_DEPLOYMENT === '1') {
    const required = {
      users: ['access_level'],
      appointments: ['reminder_2h_sent_at', 'order_code', 'booking_code', 'fee_percent', 'requested_staff'],
      customers: ['is_blacklist', 'blacklist_reason'],
      appointment_services: ['staff_id', 'processing_start_snapshot', 'processing_snapshot', 'buffer_snapshot', 'requested_staff'],
      sales: ['refunded_cents', 'fully_refunded_at', 'version', 'discount_percent', 'discount_value_cents', 'receipt_snapshot', 'close_request_key', 'close_request_hash'],
      sale_items: ['original_unit_cents', 'discount_percent', 'discount_value_cents'],
      payments: ['tendered_cents', 'change_cents'],
      cash_movements: ['id', 'request_key'],
      expenses: ['cash_movement_id'],
      sale_refunds: ['id'],
      quote_sequences: ['tenant_id'],
      appointment_quotes: ['id'],
      receipt_deliveries: ['id'],
      service_relations: ['service_id', 'related_service_id'],
      service_mandatory_relations: ['service_id', 'required_service_id', 'sort'],
      services:['operator_pricing_only', 'short_name', 'color', 'gender', 'has_variants', 'variants', 'package_only', 'quick_pick', 'staff_restricted'],
      staff_services: ['online_bookable'],
      service_operator_prices:['tenant_id','service_id','staff_id','price_cents'],
      appointment_service_timings:['tenant_id','appointment_service_id','processing_start_min','processing_min','buffer_min'],
      customer_import_batches: ['id', 'tenant_id', 'source', 'content_sha256', 'source_columns', 'record_count', 'created_by'],
      customer_import_records: ['id', 'tenant_id', 'batch_id', 'customer_id', 'row_number', 'source_customer_id', 'acquisition_date', 'source_data'],
      customer_accounts: ['id', 'tenant_id', 'email', 'first_name', 'last_name', 'phone', 'password_hash', 'failed_logins', 'locked_until'],
      customer_booking_access: ['id', 'tenant_id', 'appointment_id', 'account_id', 'recipient_email', 'reference', 'request_key', 'request_hash'],
      customer_access_sessions: ['token_hash', 'tenant_id', 'account_id', 'booking_access_id', 'expires_at'],
      customer_email_challenges: ['reference', 'tenant_id', 'purpose', 'email', 'code_hash', 'payload', 'attempts', 'expires_at', 'consumed_at', 'created_at'],
    };
    const columns = await many(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema='public' AND table_name = ANY($1::text[])`,
      [Object.keys(required)]
    );
    const found = new Set(columns.map(c => `${c.table_name}.${c.column_name}`));
    const missing = Object.entries(required).flatMap(([table, names]) =>
      names.filter(name => !found.has(`${table}.${name}`)).map(name => `${table}.${name}`));
    if (missing.length) {
      throw new Error(`Schema di produzione incompleto: ${missing.join(', ')}. Aggiorna lo schema attraverso Pubblica; nessuna migrazione eseguita dall'app.`);
    }
    log.info('Schema di produzione verificato; migrazioni gestite da Replit Publish');
    return;
  }
  await query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now(), skipped BOOLEAN NOT NULL DEFAULT false)`);
  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const done = new Set((await many('SELECT name FROM schema_migrations')).map(r => r.name));
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    const optional = sql.startsWith('-- @optional');
    try {
      await tx(async c => {
        await c.query(sql);
        await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
      });
      log.info(`Migrazione applicata: ${f}`);
    } catch (e) {
      if (!optional) throw e;
      log.warn(`Migrazione opzionale ${f} non applicata: ${e.message}`);
      await query('INSERT INTO schema_migrations(name, skipped) VALUES ($1, true)', [f]);
    }
  }
}

module.exports = { pool, query, one, many, tx, migrate };
