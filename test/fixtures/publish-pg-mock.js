'use strict';

// Mock di database solo per la prova topologica: schema Publish già completo,
// tenant sintetico e divieto esplicito di qualsiasi query di scrittura.
const pgPath = require.resolve('pg');
const http = require('node:http');
const schema = {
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
  customer_accounts:['id','tenant_id','email','first_name','last_name','phone','password_hash','failed_logins','locked_until'],
  customer_booking_access:['id','tenant_id','appointment_id','account_id','recipient_email','reference','request_key','request_hash'],
  customer_access_sessions:['token_hash','tenant_id','account_id','booking_access_id','expires_at'],
  customer_email_challenges:['reference','tenant_id','purpose','email','code_hash','payload','attempts','expires_at','consumed_at','created_at'],
};
const state = { schemaChecks: 0, writes: 0 };
const tenant = {
  id: 501,
  name: 'Salone sintetico',
  slug: process.env.DEFAULT_TENANT,
  settings: { brand: { name: 'Salone sintetico', tagline: 'Ambiente di test' } },
  modules: {},
};

async function query(sql) {
  const statement = String(sql);
  if (/\b(CREATE|ALTER|INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i.test(statement)) {
    state.writes++;
    throw new Error('Scrittura vietata nel database sintetico di publish-startup');
  }
  if (statement.includes('information_schema.columns')) {
    state.schemaChecks++;
    return {
      rows: Object.entries(schema).flatMap(([table_name, names]) =>
        names.map(column_name => ({ table_name, column_name }))),
    };
  }
  if (/FROM domains d JOIN tenants t/i.test(statement)) return { rows: [] };
  if (/FROM tenants WHERE slug=\$1/i.test(statement)) {
    return { rows: [{ ...tenant }] };
  }
  return { rows: [] };
}

require.cache[pgPath] = {
  id: pgPath,
  filename: pgPath,
  loaded: true,
  exports: {
    types: { setTypeParser() {} },
    Pool: class {
      on() {}
      query(...args) { return query(...args); }
      async connect() {
        return { query: (...args) => query(...args), release() {} };
      }
    },
  },
};

const originalListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  const callbackIndex = args.findLastIndex(argument => typeof argument === 'function');
  if (callbackIndex >= 0) {
    const callback = args[callbackIndex];
    args[callbackIndex] = function (...callbackArgs) {
      process.stdout.write(`PUBLISH_TEST_READY ${JSON.stringify({
        port: this.address()?.port,
        deployment: process.env.REPLIT_DEPLOYMENT,
        schemaChecks: state.schemaChecks,
        writes: state.writes,
      })}\n`);
      return callback.apply(this, callbackArgs);
    };
  }
  return originalListen.apply(this, args);
};
