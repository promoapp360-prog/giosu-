'use strict';
const db = require('../lib/db');
const H = require('../lib/http');
const U = require('../lib/util');
const auth = require('../lib/auth');
const { audit, dbError } = require('./admin-core');
const policy=require('../lib/appointment-policy');
const customerDedupe=require('../lib/customer-dedupe');
const treatwellImport=require('../lib/treatwell-import');
const bvanityImport=require('../lib/bvanity-import');
const bvanityAppointments=require('../lib/bvanity-appointments');
const bvanityExtra=require('../lib/bvanity-extra');
const {customerSearch}=require('../lib/customer-search');
async function limitedCustomer(req,id){
  const row=await db.one(`SELECT c.id,c.first_name,c.last_name,c.phone FROM customers c WHERE c.tenant_id=$1 AND c.id=$2
    AND EXISTS(SELECT 1 FROM appointments a WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id AND (a.staff_id=$3 OR EXISTS(SELECT 1 FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$3)))`,[req.tenant.id,id,req.user.staff_id||-1]);
  if(!row)throw H.notFound('Cliente non trovato');
  return row;
}

const STATS = `
  (SELECT count(*) FROM appointments a WHERE a.customer_id=c.id AND a.status='completato')::int AS visits,
  (SELECT COALESCE(sum(total_cents),0) FROM sales s WHERE s.customer_id=c.id AND s.status='chiusa')::int AS spent_cents,
  (SELECT min(starts_at) FROM appointments a WHERE a.customer_id=c.id AND a.starts_at > now() AND a.status IN ('confermato','in_attesa')) AS next_appointment`;

function customerFields(b) {
  return {
    first_name: U.str(b.first_name, { required: true, max: 60, name: 'Nome' }), last_name: U.str(b.last_name, { max: 60 }),
    phone: U.phone(b.phone), email: U.email(b.email), birth_date: U.date(b.birth_date || null, { name: 'Data di nascita' }),
    audience: ['donna', 'uomo', 'bambino'].includes(b.audience) ? b.audience : null,
    preferences: U.str(b.preferences, { max: 2000 }), notes: U.str(b.notes, { max: 4000 }),
    consent_privacy: U.bool(b.consent_privacy), consent_marketing: U.bool(b.consent_marketing), consent_photos: U.bool(b.consent_photos),
    is_blacklist: U.bool(b.is_blacklist), blacklist_reason: U.str(b.blacklist_reason, { max: 500 }),
  };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // prevenzione formula injection in Excel
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

module.exports = function (r) {
  async function treatwellPreview(req, parsed) {
    const alternateKey=parsed.headers.find(header=>header.trim().toLowerCase()==='alternatephonenumber');
    const phones=[...new Set(parsed.records.flatMap(row=>[
      row.phone_norm,
      alternateKey?U.normPhone(row.data[alternateKey]):null,
    ]).filter(Boolean))];
    const emails=[...new Set(parsed.records.map(row=>String(row.email||'').trim().toLowerCase()).filter(Boolean))];
    const [existing, phoneMatches, emailMatches]=await Promise.all([
      db.one('SELECT id,record_count FROM customer_import_batches WHERE tenant_id=$1 AND source=$2 AND content_sha256=$3',[req.tenant.id,'treatwell',parsed.sha256]),
      phones.length?db.one(`SELECT count(*)::int AS n FROM customers WHERE tenant_id=$1 AND NOT anonymized AND phone_norm=ANY($2::text[])`,[req.tenant.id,phones]):Promise.resolve({n:0}),
      emails.length?db.one(`SELECT count(*)::int AS n FROM customers WHERE tenant_id=$1 AND NOT anonymized AND lower(email)=ANY($2::text[])`,[req.tenant.id,emails]):Promise.resolve({n:0}),
    ]);
    return {
      sha256:parsed.sha256,columns:parsed.headers,stats:parsed.stats,
      matching_existing_phone_customers:phoneMatches.n,
      matching_existing_email_customers:emailMatches.n,
      already_imported:!!existing,
      previous_import_count:existing?.record_count||0,
    };
  }

  r.post('/api/admin/customers/import/treatwell/preview', async req => {
    auth.require(req.user,'settings.manage');
    const mime=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(mime!=='text/csv'&&mime!=='application/vnd.ms-excel')throw H.bad('Carica un file CSV.');
    const parsed=treatwellImport.parseTreatwellCsv(await H.readBody(req,treatwellImport.MAX_BYTES));
    return treatwellPreview(req,parsed);
  });

  r.post('/api/admin/customers/import/treatwell/commit', async req => {
    auth.require(req.user,'settings.manage');
    const expected=String(req.headers['x-import-sha256']||'');
    if(!/^[a-f0-9]{64}$/.test(expected))throw H.bad('Anteprima non valida: analizza di nuovo il file.');
    const mime=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(mime!=='text/csv'&&mime!=='application/vnd.ms-excel')throw H.bad('Carica un file CSV.');
    const parsed=treatwellImport.parseTreatwellCsv(await H.readBody(req,treatwellImport.MAX_BYTES));
    if(parsed.sha256!==expected)throw H.conflict('Il file è cambiato dopo l’anteprima. Analizzalo di nuovo prima di importarlo.');
    const existing=await db.one('SELECT id FROM customer_import_batches WHERE tenant_id=$1 AND source=$2 AND content_sha256=$3',[req.tenant.id,'treatwell',parsed.sha256]);
    if(existing)throw H.conflict('Questo file Treatwell è già stato importato. Non sono stati creati duplicati.');
    const imported=await db.tx(async c=>{
      const batch=await c.one(`INSERT INTO customer_import_batches(tenant_id,source,content_sha256,source_columns,record_count,created_by)
        VALUES($1,'treatwell',$2,$3,$4,$5) ON CONFLICT(tenant_id,source,content_sha256) DO NOTHING RETURNING id`,
        [req.tenant.id,parsed.sha256,parsed.headers,parsed.records.length,req.user.id]);
      if(!batch)throw H.conflict('Questo file Treatwell è già stato importato. Non sono stati creati duplicati.');
      await c.query(`CREATE TEMP TABLE treatwell_import_stage(
        row_number INT PRIMARY KEY, customer_id INT NOT NULL, first_name TEXT NOT NULL, last_name TEXT,
        phone TEXT, phone_norm TEXT, email TEXT, birth_date TEXT, audience TEXT, notes TEXT,
        source_customer_id TEXT, acquisition_date TEXT, source_data JSONB NOT NULL
      ) ON COMMIT DROP`);
      const stageRows=parsed.records.map(row=>({
        row_number:row.row_number,first_name:row.first_name,last_name:row.last_name,phone:row.phone,
        phone_norm:row.phone_norm,email:row.email,birth_date:row.birth_date,audience:row.audience,
        notes:row.notes,source_customer_id:row.source_customer_id,acquisition_date:row.acquisition_date,
        source_data:row.data,
      }));
      await c.query(`INSERT INTO treatwell_import_stage(
          row_number,customer_id,first_name,last_name,phone,phone_norm,email,birth_date,audience,notes,source_customer_id,acquisition_date,source_data)
        SELECT x.row_number,nextval(pg_get_serial_sequence('customers','id')::regclass)::int,
          x.first_name,x.last_name,x.phone,x.phone_norm,x.email,x.birth_date,x.audience,x.notes,
          x.source_customer_id,x.acquisition_date,x.source_data
        FROM jsonb_to_recordset($1::jsonb) AS x(
          row_number INT,first_name TEXT,last_name TEXT,phone TEXT,phone_norm TEXT,email TEXT,
          birth_date TEXT,audience TEXT,notes TEXT,source_customer_id TEXT,acquisition_date TEXT,source_data JSONB
        )`,[JSON.stringify(stageRows)]);
      await c.query(`INSERT INTO customers(id,tenant_id,first_name,last_name,phone,phone_norm,email,birth_date,audience,notes,created_at)
        SELECT customer_id,$1,first_name,last_name,phone,phone_norm,email,NULLIF(birth_date,'')::date,audience,notes,
          COALESCE((NULLIF(acquisition_date,'')::date)::timestamp AT TIME ZONE 'UTC',now())
        FROM treatwell_import_stage ORDER BY row_number`,[req.tenant.id]);
      await c.query(`INSERT INTO customer_import_records(
          tenant_id,batch_id,customer_id,row_number,source_customer_id,acquisition_date,source_data)
        SELECT $1,$2,customer_id,row_number,NULLIF(source_customer_id,''),NULLIF(acquisition_date,'')::date,source_data
        FROM treatwell_import_stage ORDER BY row_number`,[req.tenant.id,batch.id]);
      return {batch_id:batch.id,imported_count:parsed.records.length};
    });
    await audit(req,'import','customers',imported.batch_id,{
      source:'treatwell',record_count:imported.imported_count,content_sha256:parsed.sha256,
    });
    return imported;
  });

  // Clienti dal vecchio gestionale B-Vanity: un file per sede, i clienti già presenti vengono uniti e non duplicati.
  async function bvanityRequest(req){
    auth.require(req.user,'settings.manage');
    const mime=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(mime!=='text/csv'&&mime!=='application/vnd.ms-excel')throw H.bad('Carica un file CSV.');
    const locationId=parseInt(req.query.location_id,10);
    const loc=await db.one('SELECT id,name FROM locations WHERE tenant_id=$1 AND id=$2',[req.tenant.id,locationId||-1]);
    if(!loc)throw H.bad('Scegli la sede a cui appartiene il file.');
    const parsed=bvanityImport.parseBvanityCsv(await H.readBody(req,bvanityImport.MAX_BYTES));
    return {loc,parsed};
  }
  r.post('/api/admin/customers/import/bvanity/preview', async req => {
    const {loc,parsed}=await bvanityRequest(req);
    const existing=await db.one('SELECT id,record_count FROM customer_import_batches WHERE tenant_id=$1 AND source=$2 AND content_sha256=$3',[req.tenant.id,'bvanity',parsed.sha256]);
    const plan=await db.tx(c=>bvanityImport.plan(c,req.tenant.id,parsed));
    return {sha256:parsed.sha256,location:loc.name,stats:parsed.stats,new_customers:plan.newCount,merged_rows:plan.matched,already_imported:!!existing};
  });
  r.post('/api/admin/customers/import/bvanity/commit', async req => {
    const {loc,parsed}=await bvanityRequest(req);
    if(String(req.headers['x-import-sha256']||'')!==parsed.sha256)throw H.conflict('Il file è cambiato dopo l’anteprima. Analizzalo di nuovo prima di importarlo.');
    const result=await db.tx(async c=>{
      const batch=await c.one(`INSERT INTO customer_import_batches(tenant_id,source,content_sha256,source_columns,record_count,created_by)
        VALUES($1,'bvanity',$2,$3,$4,$5) ON CONFLICT(tenant_id,source,content_sha256) DO NOTHING RETURNING id`,
        [req.tenant.id,parsed.sha256,parsed.headers,parsed.records.length,req.user.id]);
      if(!batch)throw H.conflict('Questo file B-Vanity è già stato importato. Non sono stati creati duplicati.');
      return {batch_id:batch.id,...await bvanityImport.commit(c,req.tenant.id,loc,batch.id,parsed)};
    });
    await audit(req,'import','customers',result.batch_id,{source:'bvanity',location_id:loc.id,record_count:result.imported_count,created:result.created_count,content_sha256:parsed.sha256});
    return result;
  });

  // Appuntamenti (storico e futuri) e note tecniche dal vecchio gestionale B-Vanity: ricaricare lo stesso file non crea doppioni.
  r.post('/api/admin/appointments/import/bvanity', async req => {
    auth.require(req.user,'settings.manage');
    const parsed=bvanityAppointments.parse(await H.readBody(req,bvanityAppointments.MAX_BYTES));
    const result=await db.tx(c=>bvanityAppointments.commit(c,req.tenant.id,parsed));
    await audit(req,'import','appointments',null,{source:'bvanity',appointments:result.appointments,services:result.services,customers_created:result.customers_created,content_sha256:parsed.sha256});
    return result;
  });

  // Magazzino, fornitori, uscite e card digitali dal vecchio gestionale B-Vanity.
  r.post('/api/admin/import/bvanity-extra', async req => {
    auth.require(req.user,'settings.manage');
    const parsed=bvanityExtra.parse(await H.readBody(req,bvanityExtra.MAX_BYTES));
    const result=await db.tx(c=>bvanityExtra.commit(c,req.tenant.id,parsed));
    await audit(req,'import','inventory',null,{source:'bvanity',...result,content_sha256:parsed.sha256});
    return result;
  });

  r.get('/api/admin/customers', async req => {
    auth.require(req.user, 'clients.view');
    const t = req.tenant;
    if(req.user.role==='operator'){
       const searchParams=[t.id,req.user.staff_id||-1];
       const searchWhere=customerSearch(req.query.q,searchParams,{email:false});
       const rows=await db.many(`SELECT c.id,c.first_name,c.last_name,c.phone,c.created_at >= now()-interval '30 days' AS is_new_customer
         FROM customers c WHERE c.tenant_id=$1 AND NOT c.anonymized
        AND EXISTS(SELECT 1 FROM appointments a WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id AND (a.staff_id=$2 OR EXISTS(SELECT 1 FROM appointment_services x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$2)))
        AND (${searchWhere})
        ORDER BY c.last_name,c.first_name LIMIT 200`,searchParams);
      return {rows,total:rows.length,limited:true};
    }
    const params = [t.id];
    let where = 'c.tenant_id=$1 AND NOT c.anonymized';
    if (req.query.q) {
      where += ` AND (${customerSearch(req.query.q,params)})`;
    }
    if (['donna', 'uomo', 'bambino'].includes(req.query.audience)) { params.push(req.query.audience); where += ` AND c.audience=$${params.length}`; }
    const locFilter = parseInt(req.query.location_id, 10);
    if (locFilter) {
      // Cliente della sede: etichetta ripresa dal vecchio gestionale oppure almeno un appuntamento in quel salone.
      params.push(locFilter);
      where += ` AND ($${params.length} = ANY(c.location_ids) OR EXISTS(SELECT 1 FROM appointments a LEFT JOIN staff st ON st.id=a.staff_id
        WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id AND COALESCE(a.location_id, st.location_id)=$${params.length}))`;
    }
    const days = parseInt(req.query.inactive_days || t.settings.crm.inactive_days || 60, 10);
    if (req.query.filter === 'inactive') where += ` AND c.last_visit_at IS NOT NULL AND c.last_visit_at < now() - interval '${days} days'`;
    if (req.query.filter === 'never') where += ` AND c.last_visit_at IS NULL`;
    if (req.query.filter === 'new') where += ` AND c.created_at > now() - interval '30 days'`;
    if (req.query.filter === 'birthday') where += ` AND to_char(c.birth_date,'MM') = to_char(now(),'MM')`;
    if (req.query.filter === 'marketing') where += ` AND c.consent_marketing`;
    if (req.query.filter === 'online') where += ` AND EXISTS(SELECT 1 FROM appointments a WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id AND a.source='online')`;
    if (req.query.filter === 'no_phone') where += ` AND (c.phone IS NULL OR trim(c.phone)='')`;
    if (req.query.filter === 'blacklist') where += ` AND c.is_blacklist`;
    const limit = Math.min(parseInt(req.query.limit || '200', 10) || 200, 1000);
    const offset = Math.max(parseInt(req.query.offset || '0', 10) || 0, 0);
    const rows = await db.many(`SELECT c.*, c.created_at >= now()-interval '30 days' AS is_new_customer, ${STATS}
      FROM customers c WHERE ${where} ORDER BY c.last_name NULLS LAST, c.first_name LIMIT ${limit} OFFSET ${offset}`, params);
    const total = await db.one(`SELECT count(*)::int n FROM customers c WHERE ${where}`, params);
    return { rows:policy.owner(req.user)?rows:rows.map(({spent_cents,...c})=>c), total: total.n };
  });

  r.get('/api/admin/customers/match-phone', async req => {
    auth.require(req.user, 'clients.view');
    const phoneNorm=U.normPhone(req.query.phone);
    if(!phoneNorm)return {exists:false,customer:null};
    const ownStaff=req.user.role==='operator'?(req.user.staff_id||-1):null;
    const row=await db.one(`SELECT c.id,c.first_name,c.last_name,c.phone,
        c.created_at >= now()-interval '30 days' AS is_new_customer
      FROM customers c
      WHERE c.tenant_id=$1 AND c.phone_norm=$2 AND NOT c.anonymized
        AND ($3::int IS NULL OR EXISTS(
          SELECT 1 FROM appointments a WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id
            AND (a.staff_id=$3 OR EXISTS(SELECT 1 FROM appointment_services x
              WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id AND x.staff_id=$3))))
      ORDER BY c.id LIMIT 1`,[req.tenant.id,phoneNorm,ownStaff]);
    return {exists:!!row,customer:row||null};
  });

  r.post('/api/admin/customers', async req => {
    auth.require(req.user, 'clients.edit');
    const f = customerFields(await H.parseJson(req));
    const pn = U.normPhone(f.phone);
    const row = await db.tx(async c=>{
      const dup=await customerDedupe.findPhoneDuplicate(c,req.tenant.id,f.phone);
      if(dup)throw H.conflict('Questo numero è già associato a una scheda cliente. Apri la scheda esistente invece di crearne una seconda.',{id:dup.id});
      return c.one(`INSERT INTO customers(tenant_id, first_name, last_name, phone, phone_norm, email, birth_date, audience, preferences, notes,
                                  consent_privacy, consent_marketing, consent_photos, is_blacklist, blacklist_reason, consent_updated_at)
                                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now()) RETURNING *`,
        [req.tenant.id, f.first_name, f.last_name, f.phone, pn, f.email, f.birth_date, f.audience, f.preferences, f.notes, f.consent_privacy, f.consent_marketing, f.consent_photos, f.is_blacklist, f.is_blacklist ? f.blacklist_reason : null]);
    });
    await audit(req, 'create', 'customer', row.id);
    return row;
  });

  r.put('/api/admin/customers/:id', async req => {
    auth.require(req.user, 'clients.edit');
    const f = customerFields(await H.parseJson(req));
    const id=U.int(req.params.id);
    const row = await db.tx(async c=>{
      const current=await c.one('SELECT id FROM customers WHERE tenant_id=$1 AND id=$2 AND NOT anonymized FOR UPDATE',[req.tenant.id,id]);
      if(!current)return null;
      const dup=await customerDedupe.findPhoneDuplicate(c,req.tenant.id,f.phone,id);
      if(dup)throw H.conflict('Questo numero è già associato a un’altra scheda cliente.',{id:dup.id});
      return c.one(`UPDATE customers SET first_name=$3, last_name=$4, phone=$5, phone_norm=$6, email=$7, birth_date=$8, audience=$9, preferences=$10, notes=$11,
                                  consent_updated_at = CASE WHEN consent_privacy<>$12 OR consent_marketing<>$13 OR consent_photos<>$14 THEN now() ELSE consent_updated_at END,
                                  consent_privacy=$12, consent_marketing=$13, consent_photos=$14, is_blacklist=$15, blacklist_reason=$16
                                WHERE tenant_id=$1 AND id=$2 AND NOT anonymized RETURNING *`,
        [req.tenant.id, id, f.first_name, f.last_name, f.phone, U.normPhone(f.phone), f.email, f.birth_date, f.audience, f.preferences, f.notes, f.consent_privacy, f.consent_marketing, f.consent_photos, f.is_blacklist, f.is_blacklist ? f.blacklist_reason : null]);
    });
    if (!row) throw H.notFound();
    await audit(req, 'update', 'customer', row.id);
    return row;
  });

  r.get('/api/admin/customers/:id', async req => {
    auth.require(req.user, 'clients.view');
    const t = req.tenant; const id = U.int(req.params.id, { min: 1 });
    if(req.user.role==='operator'){
      const customer=await limitedCustomer(req,id);
      const notes=await db.many(`SELECT n.id,n.kind,n.body,n.created_at,s.name staff_name,u.username FROM customer_notes n
        LEFT JOIN staff s ON s.id=n.staff_id LEFT JOIN users u ON u.id=n.user_id
        WHERE n.tenant_id=$1 AND n.customer_id=$2 AND n.kind IN ('formula','tecnica','prodotti') ORDER BY n.created_at DESC`,[t.id,id]);
      return {customer,notes,limited:true};
    }
    const c = await db.one(`SELECT c.*, ${STATS} FROM customers c WHERE c.tenant_id=$1 AND c.id=$2`, [t.id, id]);
    if (!c) throw H.notFound('Cliente non trovato');
    const finance = policy.owner(req.user);
    const [appointments, notes, photos, packages, giftcards, ledger, sales, importedSources] = await Promise.all([
      db.many(`SELECT a.id, a.starts_at, a.ends_at, a.status, a.total_cents, a.customer_notes, a.internal_notes, s.name staff_name,
                      (SELECT string_agg(name, ', ' ORDER BY sort) FROM appointment_services x WHERE x.appointment_id=a.id) services
                 FROM appointments a JOIN staff s ON s.id=a.staff_id WHERE a.tenant_id=$1 AND a.customer_id=$2 ORDER BY a.starts_at DESC LIMIT 200`, [t.id, id]),
      db.many(`SELECT n.*, s.name staff_name, u.username FROM customer_notes n LEFT JOIN staff s ON s.id=n.staff_id LEFT JOIN users u ON u.id=n.user_id
                WHERE n.tenant_id=$1 AND n.customer_id=$2 ORDER BY n.created_at DESC`, [t.id, id]),
      db.many(`SELECT id, media_id, label, created_at FROM customer_photos WHERE tenant_id=$1 AND customer_id=$2 ORDER BY created_at DESC`, [t.id, id]),
      db.many(`SELECT * FROM customer_packages WHERE tenant_id=$1 AND customer_id=$2 ORDER BY created_at DESC`, [t.id, id]),
      db.many(`SELECT * FROM gift_cards WHERE tenant_id=$1 AND customer_id=$2 ORDER BY created_at DESC`, [t.id, id]),
      db.many(`SELECT * FROM loyalty_ledger WHERE tenant_id=$1 AND customer_id=$2 ORDER BY created_at DESC LIMIT 100`, [t.id, id]),
      finance ? db.many(`SELECT s.id, s.closed_at, s.total_cents, s.discount_cents, p.title promo, (SELECT string_agg(name, ', ') FROM sale_items i WHERE i.sale_id=s.id) items
                           FROM sales s LEFT JOIN promotions p ON p.id=s.promotion_id WHERE s.tenant_id=$1 AND s.customer_id=$2 AND s.status='chiusa' ORDER BY s.closed_at DESC LIMIT 200`, [t.id, id]) : [],
      finance ? db.many(`SELECT b.source,b.source_columns,r.row_number,r.source_customer_id,
          r.acquisition_date,r.source_data,r.created_at
        FROM customer_import_records r JOIN customer_import_batches b ON b.id=r.batch_id AND b.tenant_id=r.tenant_id
        WHERE r.tenant_id=$1 AND r.customer_id=$2 ORDER BY r.created_at DESC,r.id DESC`,[t.id,id]) : [],
    ]);
    const freq = appointments.filter(a => a.status === 'completato').map(a => +new Date(a.starts_at)).sort();
    let avgDays = null;
    if (freq.length > 1) avgDays = Math.round((freq[freq.length - 1] - freq[0]) / 86400000 / (freq.length - 1));
    if(!finance){delete c.spent_cents;return { customer:c,appointments,notes,photos,packages:[],giftcards:[],ledger:[],sales:[],avg_days_between_visits:avgDays };}
    return { customer: c, appointments, notes, photos, packages, giftcards, ledger, sales, imported_sources:importedSources, avg_days_between_visits: avgDays };
  });

  r.post('/api/admin/customers/:id/notes', async req => {
    auth.require(req.user, 'clients.edit', 'clients.notes');
    const b = await H.parseJson(req);
    const id = U.int(req.params.id, { min: 1 });
    if(req.user.role==='operator'){
      await limitedCustomer(req,id);
      if(!['formula','tecnica','prodotti'].includes(b.kind))throw H.forbidden('Puoi inserire soltanto note tecniche.');
      b.staff_id=req.user.staff_id;
    }
    if(b.staff_id && !await db.one('SELECT 1 FROM staff WHERE tenant_id=$1 AND id=$2',[req.tenant.id,U.int(b.staff_id,{min:1})]))throw H.bad('Operatore non valido');
    const ok = await db.one('SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2', [req.tenant.id, id]);
    if (!ok) throw H.notFound();
    return db.one(`INSERT INTO customer_notes(tenant_id, customer_id, kind, body, staff_id, user_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.tenant.id, id, U.oneOf(b.kind || 'nota', ['nota', 'formula', 'prodotti', 'tecnica'], 'Tipo'), U.str(b.body, { required: true, max: 4000, name: 'Testo' }),
        b.staff_id ? U.int(b.staff_id) : req.user.staff_id, req.user.id]);
  });
  r.delete('/api/admin/customers/:id/notes/:noteId', async req => {
    auth.require(req.user, 'clients.edit');
    await db.query('DELETE FROM customer_notes WHERE tenant_id=$1 AND customer_id=$2 AND id=$3', [req.tenant.id, U.int(req.params.id), U.int(req.params.noteId)]);
    return { ok: true };
  });

  r.post('/api/admin/customers/:id/photos', async req => {
    auth.require(req.user, 'clients.edit');
    const b = await H.parseJson(req);
    const id = U.int(req.params.id, { min: 1 });
    const c = await db.one('SELECT consent_photos FROM customers WHERE tenant_id=$1 AND id=$2', [req.tenant.id, id]);
    if (!c) throw H.notFound();
    if (!c.consent_photos) throw H.bad('Il cliente non ha dato il consenso alle fotografie. Registra prima il consenso nella scheda.');
    const m = await db.one('SELECT id FROM media WHERE tenant_id=$1 AND id=$2', [req.tenant.id, U.int(b.media_id, { min: 1 })]);
    if (!m) throw H.bad('Immagine non valida');
    await db.query('UPDATE media SET is_private=true WHERE id=$1', [m.id]);
    return db.one('INSERT INTO customer_photos(tenant_id, customer_id, media_id, label) VALUES ($1,$2,$3,$4) RETURNING *', [req.tenant.id, id, m.id, U.str(b.label, { max: 100 })]);
  });
  r.delete('/api/admin/customers/:id/photos/:photoId', async req => {
    auth.require(req.user, 'clients.edit');
    const p = await db.one('DELETE FROM customer_photos WHERE tenant_id=$1 AND customer_id=$2 AND id=$3 RETURNING media_id', [req.tenant.id, U.int(req.params.id), U.int(req.params.photoId)]);
    if (p) await db.query('DELETE FROM media WHERE tenant_id=$1 AND id=$2', [req.tenant.id, p.media_id]);
    return { ok: true };
  });

  r.post('/api/admin/customers/:id/points', async req => {
    auth.require(req.user, 'marketing.manage', 'cash.use');
    const b = await H.parseJson(req);
    const id = U.int(req.params.id, { min: 1 });
    const pts = U.int(b.points, { required: true, min: -100000, max: 100000, name: 'Punti' });
    return db.tx(async c => {
      const cu = await c.one('UPDATE customers SET points=points+$3 WHERE tenant_id=$1 AND id=$2 RETURNING points', [req.tenant.id, id, pts]);
      if (!cu) throw H.notFound();
      if (cu.points < 0) throw H.bad('Saldo punti insufficiente');
      await c.query('INSERT INTO loyalty_ledger(tenant_id, customer_id, points, reason) VALUES ($1,$2,$3,$4)', [req.tenant.id, id, pts, U.str(b.reason, { max: 200 }) || 'Rettifica manuale']);
      return cu;
    });
  });

  r.post('/api/admin/customers/:id/merge', async req => {
    auth.require(req.user, 'clients.export');
    const b = await H.parseJson(req);
    const keep = U.int(req.params.id, { min: 1 }); const drop = U.int(b.merge_id, { min: 1 });
    if (keep === drop) throw H.bad('Seleziona due clienti diversi');
    await db.tx(async c => {
      const both = await c.many('SELECT id FROM customers WHERE tenant_id=$1 AND id = ANY($2::int[])', [req.tenant.id, [keep, drop]]);
      if (both.length !== 2) throw H.notFound();
      for (const tbl of ['appointments', 'sales', 'customer_notes', 'customer_photos', 'customer_packages', 'gift_cards', 'loyalty_ledger', 'waitlist', 'notification_log'])
        await c.query(`UPDATE ${tbl} SET customer_id=$1 WHERE customer_id=$2`, [keep, drop]);
      await c.query('UPDATE customer_import_records SET customer_id=$1 WHERE tenant_id=$3 AND customer_id=$2',[keep,drop,req.tenant.id]);
      await c.query('UPDATE customers k SET points=k.points + d.points FROM customers d WHERE k.id=$1 AND d.id=$2', [keep, drop]);
      await c.query('DELETE FROM customers WHERE id=$1', [drop]);
    });
    await audit(req, 'merge', 'customer', keep, { merged: drop });
    return { ok: true };
  });

  // ---------- GDPR ----------
  r.get('/api/admin/customers/:id/gdpr-export', async (req, res) => {
    auth.require(req.user, 'clients.export');
    const id = U.int(req.params.id, { min: 1 }); const t = req.tenant;
    const customer = await db.one('SELECT * FROM customers WHERE tenant_id=$1 AND id=$2', [t.id, id]);
    if (!customer) throw H.notFound();
    const data = {
      generated_at: new Date().toISOString(), titolare: t.settings.contact.legal_name || t.settings.brand.name, customer,
      appointments: await db.many('SELECT id, starts_at, ends_at, status, customer_notes, total_cents FROM appointments WHERE tenant_id=$1 AND customer_id=$2', [t.id, id]),
      services: await db.many('SELECT x.name, x.starts_at, x.price_cents FROM appointment_services x JOIN appointments a ON a.id=x.appointment_id WHERE a.tenant_id=$1 AND a.customer_id=$2', [t.id, id]),
      notes: await db.many('SELECT kind, body, created_at FROM customer_notes WHERE tenant_id=$1 AND customer_id=$2', [t.id, id]),
      imported_sources: policy.owner(req.user)?await db.many(`SELECT b.source,b.source_columns,r.row_number,r.source_customer_id,
          r.acquisition_date,r.source_data,r.created_at
        FROM customer_import_records r JOIN customer_import_batches b ON b.id=r.batch_id AND b.tenant_id=r.tenant_id
        WHERE r.tenant_id=$1 AND r.customer_id=$2 ORDER BY r.created_at DESC,r.id DESC`,[t.id,id]):[],
      purchases: await db.many(`SELECT s.closed_at, s.total_cents, (SELECT json_agg(json_build_object('name', name, 'qty', qty, 'total_cents', total_cents)) FROM sale_items WHERE sale_id=s.id) items
                                  FROM sales s WHERE s.tenant_id=$1 AND s.customer_id=$2 AND s.status='chiusa'`, [t.id, id]),
      loyalty: await db.many('SELECT points, reason, created_at FROM loyalty_ledger WHERE tenant_id=$1 AND customer_id=$2', [t.id, id]),
      messages: await db.many('SELECT template_key, channel, status, created_at FROM notification_log WHERE tenant_id=$1 AND customer_id=$2', [t.id, id]),
    };
    await audit(req, 'gdpr_export', 'customer', id);
    H.send(res, 200, JSON.stringify(data, null, 2), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="dati-cliente-${id}.json"` });
  });

  // Diritto all'oblio: anonimizza i dati personali mantenendo i dati contabili aggregati
  r.post('/api/admin/customers/:id/anonymize', async req => {
    auth.require(req.user, 'clients.export');
    const id = U.int(req.params.id, { min: 1 });
    await db.tx(async c => {
      const row = await c.one(`UPDATE customers SET first_name='Cliente', last_name='anonimizzato #' || id, phone=NULL, phone_norm=NULL, email=NULL, birth_date=NULL,
                               preferences=NULL, notes=NULL, consent_privacy=false, consent_marketing=false, consent_photos=false, anonymized=true, consent_updated_at=now()
                              WHERE tenant_id=$1 AND id=$2 RETURNING id`, [req.tenant.id, id]);
      if (!row) throw H.notFound();
      await c.query('DELETE FROM customer_notes WHERE customer_id=$1', [id]);
      await c.query('DELETE FROM media WHERE id IN (SELECT media_id FROM customer_photos WHERE customer_id=$1)', [id]);
      await c.query('DELETE FROM waitlist WHERE customer_id=$1', [id]);
      await c.query('DELETE FROM customer_import_records WHERE tenant_id=$1 AND customer_id=$2',[req.tenant.id,id]);
      await c.query(`DELETE FROM customer_email_challenges WHERE tenant_id=$1 AND purpose='booking'
        AND payload->>'access_id' IN (SELECT x.id::text FROM customer_booking_access x JOIN appointments a ON a.id=x.appointment_id
          WHERE x.tenant_id=$1 AND a.customer_id=$2)`,[req.tenant.id,id]);
      await c.query(`DELETE FROM customer_booking_access WHERE tenant_id=$1 AND appointment_id IN
        (SELECT id FROM appointments WHERE tenant_id=$1 AND customer_id=$2)`,[req.tenant.id,id]);
      await c.query(`UPDATE appointments SET customer_notes=NULL WHERE customer_id=$1`, [id]);
      await c.query(`UPDATE notification_log SET to_addr=NULL, body=NULL WHERE customer_id=$1`, [id]);
    });
    await audit(req, 'gdpr_anonymize', 'customer', id);
    return { ok: true };
  });

  r.get('/api/admin/customers-export.csv', async (req, res) => {
    auth.require(req.user, 'clients.export');
    const rows = await db.many(`SELECT c.id, c.first_name, c.last_name, c.phone, c.email, c.birth_date, c.audience, c.points, c.consent_privacy, c.consent_marketing,
                                       c.last_visit_at, c.created_at, ${STATS} FROM customers c WHERE c.tenant_id=$1 AND NOT c.anonymized ORDER BY c.last_name, c.first_name`, [req.tenant.id]);
    const head = ['id', 'nome', 'cognome', 'telefono', 'email', 'data_nascita', 'categoria', 'punti', 'consenso_privacy', 'consenso_marketing', 'ultima_visita', 'creato', 'visite', 'speso_euro'];
    const lines = [head.join(';')].concat(rows.map(r => [r.id, r.first_name, r.last_name, r.phone, r.email, r.birth_date, r.audience, r.points, r.consent_privacy ? 'si' : 'no',
      r.consent_marketing ? 'si' : 'no', r.last_visit_at, r.created_at, r.visits, (r.spent_cents / 100).toFixed(2).replace('.', ',')].map(csvCell).join(';')));
    await audit(req, 'export', 'customers', null, { count: rows.length });
    H.send(res, 200, '﻿' + lines.join('\n'), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="clienti.csv"' });
  });

  r.delete('/api/admin/customers/:id', async req => {
    auth.require(req.user, 'clients.export');
    try {
      const row = await db.one(`DELETE FROM customers WHERE tenant_id=$1 AND id=$2 AND NOT EXISTS (SELECT 1 FROM sales WHERE customer_id=$2 AND status='chiusa') RETURNING id`, [req.tenant.id, U.int(req.params.id)]);
      if (!row) throw H.conflict('Il cliente ha movimenti di cassa registrati: usa “Anonimizza” per cancellarne i dati personali.');
      return { ok: true };
    } catch (e) { throw dbError(e); }
  });
};
