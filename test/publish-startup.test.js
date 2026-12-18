'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const root = path.join(__dirname, '..');

// Pool finto in un processo isolato: nessun accesso a database o Secrets reali.
function run(published, missing = '') {
  const result = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const calls = [];
    const published = ${JSON.stringify(published)};
    const missing = ${JSON.stringify(missing)};
    fs.readdirSync = () => ['synthetic.sql'];
    fs.readFileSync = ((original) => function(file, ...args) {
      if (String(file).endsWith('/synthetic.sql')) return 'SELECT 42';
      return original.call(this, file, ...args);
    })(fs.readFileSync);
    const columns = {
      users:['access_level'],
      appointments:['reminder_2h_sent_at','order_code','booking_code','fee_percent','requested_staff'],
      customers:['is_blacklist','blacklist_reason'],
      appointment_services:['staff_id','processing_start_snapshot','processing_snapshot','buffer_snapshot','requested_staff'],
      sales:['refunded_cents','fully_refunded_at','version','discount_percent','discount_value_cents','receipt_snapshot','close_request_key','close_request_hash'],
      sale_items:['original_unit_cents','discount_percent','discount_value_cents'],
      payments:['tendered_cents','change_cents'],
      cash_movements:['id','request_key'],expenses:['cash_movement_id'],
      sale_refunds:['id'],quote_sequences:['tenant_id'],appointment_quotes:['id'],receipt_deliveries:['id'],
      service_relations:['service_id','related_service_id'],
      service_mandatory_relations:['service_id','required_service_id','sort'],
      services:['operator_pricing_only','short_name','color','gender','has_variants','variants','package_only','quick_pick','staff_restricted'],
      staff_services:['online_bookable'],
      service_operator_prices:['tenant_id','service_id','staff_id','price_cents'],
      appointment_service_timings:['tenant_id','appointment_service_id','processing_start_min','processing_min','buffer_min'],
      customer_import_batches:['id','tenant_id','source','content_sha256','source_columns','record_count','created_by'],
      customer_import_records:['id','tenant_id','batch_id','customer_id','row_number','source_customer_id','acquisition_date','source_data'],
      customer_accounts:['id','tenant_id','email','first_name','last_name','phone','password_hash','failed_logins','locked_until'],
      customer_booking_access:['id','tenant_id','appointment_id','account_id','recipient_email','reference','request_key','request_hash'],
      customer_access_sessions:['token_hash','tenant_id','account_id','booking_access_id','expires_at'],
      customer_email_challenges:['reference','tenant_id','purpose','email','code_hash','payload','attempts','expires_at','consumed_at','created_at']
    };
    async function query(sql, params) {
      calls.push({sql,params});
      if (sql.includes('information_schema.columns')) return {rows:Object.entries(columns).flatMap(([table_name,names]) =>
        names.filter(name=>table_name+'.'+name!==missing).map(column_name=>({table_name,column_name})))};
      return {rows:[]};
    }
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = {id:pgPath,filename:pgPath,loaded:true,exports:{
      types:{setTypeParser(){}},
      Pool:class {on(){} query(...args){return query(...args)} async connect(){return {query,release(){}}}}
    }};
    require('./server/lib/db').migrate().then(
      ()=>console.log(JSON.stringify({ok:true,calls})),
      error=>console.log(JSON.stringify({ok:false,error:error.message,calls}))
    );
  `], {
    cwd: root,
    env: { PATH: process.env.PATH, DATABASE_URL: 'postgresql://unused.invalid/synthetic', REPLIT_DEPLOYMENT: published ? '1' : '' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split('\n').at(-1));
}

test('published startup verifies schema without replaying migrations or writing the ledger', () => {
  const result = run(true);
  assert.equal(result.ok, true);
  assert.equal(result.calls.length, 1);
  assert.match(result.calls[0].sql, /^SELECT/);
  assert.ok(!result.calls.some(c => /\b(CREATE|ALTER|INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i.test(c.sql)));
});

test('published startup fails explicitly and read-only when schema is incomplete', () => {
  for (const missing of ['users.access_level', 'appointments.reminder_2h_sent_at', 'sales.receipt_snapshot', 'receipt_deliveries.id', 'service_relations.related_service_id', 'service_mandatory_relations.required_service_id', 'staff_services.online_bookable', 'services.short_name', 'customer_import_records.source_data', 'customer_import_batches.source', 'customer_access_sessions.token_hash', 'customer_email_challenges.code_hash','services.operator_pricing_only','service_operator_prices.staff_id','appointment_service_timings.processing_min']) {
    const result = run(true, missing);
    assert.equal(result.ok, false);
    assert.ok(result.error.includes(missing));
    assert.equal(result.calls.length, 1);
    assert.match(result.calls[0].sql, /^SELECT/);
  }
});

test('development retains the existing transactional migration runner', () => {
  const result = run(false);
  assert.equal(result.ok, true);
  const sql = result.calls.map(c => c.sql);
  assert.ok(sql.some(s => s.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')));
  assert.ok(sql.includes('BEGIN'));
  assert.ok(sql.includes('SELECT 42'));
  assert.ok(sql.some(s => s.startsWith('INSERT INTO schema_migrations')));
  assert.ok(sql.includes('COMMIT'));
});

function tomlSection(source, wanted) {
  const values = {};
  let active = wanted === '';
  for (const line of source.split(/\r?\n/)) {
    const header = line.match(/^\[+([^\]]+)\]+$/);
    if (header) {
      if (active) break;
      active = header[1] === wanted;
      continue;
    }
    if (!active) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (match) values[match[1]] = JSON.parse(match[2]);
  }
  return values;
}

function waitForPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function startProcess(command, args, env, readyPattern, label) {
  const child = spawn(command, args, {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let output = '';
  const waitReady = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${label} non pronto. Output:\n${output}`)), 15000);
    const inspect = chunk => {
      output += chunk.toString();
      const match = output.match(readyPattern);
      if (match) {
        clearTimeout(timeout);
        resolve({ child, output, match });
      }
    };
    child.stdout.on('data', inspect);
    child.stderr.on('data', inspect);
    child.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(`${label} terminato (${code ?? signal}). Output:\n${output}`));
    });
  });
  return { child, waitReady };
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  let timeout;
  await Promise.race([
    once(child, 'exit'),
    new Promise(resolve => { timeout = setTimeout(resolve, 3000); }),
  ]);
  clearTimeout(timeout);
  try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

async function getLocal(port, pathname) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    signal: AbortSignal.timeout(5000),
  });
  return { status: response.status, headers: response.headers, body: await response.text() };
}

test('published .replit deployment starts the salon server on / without Replit artifacts', async t => {
  assert.ok(!fs.existsSync(path.join(root, 'artifacts')), 'la cartella artifacts/ del template Replit non deve esserci');
  const replit = fs.readFileSync(path.join(root, '.replit'), 'utf8');
  const deployment = tomlSection(replit, 'deployment');
  const env = tomlSection(replit, 'env');
  const ports = [...replit.matchAll(/\[\[ports\]\]\s*\nlocalPort\s*=\s*(\d+)\s*\nexternalPort\s*=\s*(\d+)/g)].map(m => [Number(m[1]), Number(m[2])]);
  assert.equal(deployment.deploymentTarget, 'autoscale');
  assert.deepEqual(deployment.run, ['node', 'server/index.js']);
  assert.deepEqual(ports, [[3000, 80]], 'una sola porta esposta: 3000 -> 80');

  const salonPort = await waitForPort();
  const fixture = path.join(__dirname, 'fixtures', 'publish-pg-mock.js');
  let salonChild;
  t.after(async () => { await stopProcess(salonChild); });

  const salonProcess = startProcess(deployment.run[0], deployment.run.slice(1), {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://synthetic.invalid/publish-test',
    REPLIT_DEPLOYMENT: '1',
    DEFAULT_TENANT: env.DEFAULT_TENANT,
    APP_TIMEZONE: 'UTC',
    PORT: String(salonPort),
    DISABLE_SCHEDULER: '1',
    NODE_OPTIONS: `--require="${fixture}"`,
  }, /PUBLISH_TEST_READY (\{[^\r\n]+\})/, 'servizio del salone');
  salonChild = salonProcess.child;

  const { match: salonReady } = await salonProcess.waitReady;
  const startup = JSON.parse(salonReady[1]);
  assert.equal(startup.port, salonPort);
  assert.equal(startup.deployment, '1');
  assert.equal(startup.schemaChecks, 1, 'Publish deve verificare lo schema predisposto');
  assert.equal(startup.writes, 0, 'l’avvio pubblicato deve restare in sola lettura');

  const [home, admin, health] = await Promise.all([
    getLocal(salonPort, '/'),
    getLocal(salonPort, '/admin'),
    getLocal(salonPort, '/healthz'),
  ]);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type') || '', /text\/html/);
  assert.match(home.body, /Salone sintetico/);
  assert.equal(admin.status, 200);
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { ok: true });
});
