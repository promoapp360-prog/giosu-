'use strict';
/*
 * Seed iniziale del tenant Giò Parrucchieri (Sant'Agnello e Meta).
 * Contiene SOLO dati reali o di configurazione: anagrafica, due sedi, orari, listini pubblicati
 * su gioparrucchieri.com, operatori da completare e utente titolare.
 * Le durate dei servizi sono stime da confermare con il salone (il sito pubblica solo i prezzi).
 * I dati dimostrativi si caricano a parte con `npm run seed:demo` e sono marcati is_demo.
 */
const db = require('./lib/db');
const log = require('./lib/log');
const auth = require('./lib/auth');
const notifications = require('./lib/notifications');
const TENANT_SLUG = process.env.DEFAULT_TENANT || 'gio-parrucchieri';
const ADMIN_USERNAME = 'gio-admin';

const HOURS = { 0: [], 1: [], 2: [['09:00', '19:30']], 3: [['09:00', '19:30']], 4: [['09:00', '19:30']], 5: [['09:00', '19:30']], 6: [['09:00', '19:00']] };

const SETTINGS = {
  brand: { name: 'Giò Parrucchieri', tagline: 'Salone di bellezza della penisola sorrentina', primary: '#111111', accent: '#FF0035', background: '#ffffff',
    font_heading: 'Cormorant Garamond', font_body: 'Poppins', logo_url: '', favicon_url: '/assets/gio/favicon.png' },
  contact: {
    address: 'Corso Italia, 72/74', city: "Sant'Agnello", zip: '80065', province: 'NA', phone: '081 878 4742', whatsapp: '', email: '',
    maps_url: 'https://www.google.com/maps/place?hl=it&gl=IT&q=place_id:ChIJp9AMEkSZOxMRAlC6AuhwmIw', lat: 40.6298897, lng: 14.3959031,
    instagram: 'https://www.instagram.com/gioparrucchierii/', facebook: 'https://www.facebook.com/gioparrucchierisantagnello', tiktok: '',
    youtube: 'https://www.youtube.com/channel/UC4GEvkE6_XdwbCtvQC5AyMg', legal_name: '', vat: '',
  },
  hours: HOURS,
  booking: { enabled: true, slot_step_min: 15, min_notice_min: 120, max_advance_days: 60, cancel_min_hours: 24, require_approval: false, allow_staff_choice: true,
    terms: 'Puoi annullare o spostare la prenotazione online fino a 24 ore prima. Per modifiche oltre questo termine, contatta il salone.' },
  site: {
    hero_title: 'Giò Parrucchieri',
    hero_subtitle: 'Salone della penisola sorrentina nato nel 2005 dall’intraprendenza e dalla passione di Giosuè D’Esposito.',
    hero_image: '/assets/gio/salone/panoramica.jpg',
    about_title: 'Giosuè D’Esposito',
    about_text: 'Ha frequentato l’Intercosmo con Luca Valli, ha acquisito nuove tecniche di taglio con la scuola di Parnazzini ed ha preso parte a master class di Tuula Kaunisto con Pivot Point.',
    about_image: '/assets/gio/salone/giosue.jpg',
    show_reviews: false, show_gallery: true, show_staff: false, show_promotions: false, show_giftcards: false,
    giftcard_text: '', treatwell_url: '',
    google_maps_url: 'https://www.google.com/maps/place?hl=it&gl=IT&q=place_id:ChIJp9AMEkSZOxMRAlC6AuhwmIw',
    google_rating: 4.9, google_review_count: 117, google_rating_updated: '17 dicembre 2026',
    seo_description: "Giò Parrucchieri, saloni a Sant'Agnello (Corso Italia 72/74) e Meta (P.za Vittorio Veneto 12). Taglio, piega, colore, schiariture Mounir, trattamenti Olaplex. Prenota online.",
  },
  notifications: { email_enabled: false, whatsapp_enabled: false, reminder_hours: 24, review_request: false, birthday: false },
};

// Sedi: la prima è quella principale.
const LOCATIONS = [
  { key: 'sa', name: "Giò Parrucchieri – Sant'Agnello", address: "Corso Italia 72/74, 80065 Sant'Agnello (NA)", phone: '081 878 4742', main: true },
  { key: 'meta', name: 'Giò Parrucchieri – Meta', address: 'P.za Vittorio Veneto 12, 80062 Meta (NA)', phone: '081 0571954', main: false },
];

// Listini pubblicati su gioparrucchieri.com (giugno 2026 Sant'Agnello, maggio 2022 Meta).
// [categoria, nome, prezzo €, "a partire da", durata stimata min, inizio posa, posa, prenotabile online]
const LISTINI = {
  sa: {
    Stilistico: [
      ['Taglio', 30, false, 45], ['Piega', 22, true, 45], ['Piega extension', 25, false, 60],
      ['Acconciatura da sera', 50, true, 60], ['Acconciatura cerimonie', 70, true, 75], ['Acconciatura sposa', 150, true, 120, 0, 0, false],
    ],
    Lavaggio: [
      ['Ricostruzione Strong Olaplex', 25, false, 30], ['Ricostruzione Lite Olaplex', 15, false, 20], ['Trattamento Olaplex', 10, false, 15],
      ['Ricostruzione Nika K19', 27, false, 30], ['Trattamento al tartufo bianco', 17, false, 20], ['Trattamento purificante e curativo', 12, false, 20],
    ],
    Tecnico: [
      ['Colore ad olio senza ammoniaca', 40, false, 90, 20, 35], ['Colorazione classica in crema', 35, false, 90, 20, 35], ['Colorazione in 10 minuti', 38, false, 45, 15, 10],
      ['Tonalizzazione', 18, true, 45, 10, 20], ['Schiariture', 80, true, 150, 45, 45], ['Ondulazioni', 60, true, 120, 30, 30],
      ['Marmorizzazione', 35, true, 90, 20, 30], ['Extension totale', 299, true, 180, 0, 0, false], ['Extension parziale', 150, true, 120, 0, 0, false],
    ],
    Mounir: [
      ['Master transformation Mounir', 300, false, 240, 0, 0, false], ['Colore + Tonalizzazione Mounir', 70, false, 120, 20, 35], ['Colore in radice Mounir', 33, false, 90, 20, 35],
      ['Tonalizzazione Mounir', 35, false, 45, 10, 20], ['Hair Touch Mounir', 180, false, 180, 0, 0, false], ['Piega Gloss', 25, false, 45],
    ],
  },
  meta: {
    Stilistico: [
      ['Taglio', 20, true, 45], ['Piega', 15, true, 45], ['Piega Olaplex', 25, false, 45],
      ['Raccolti', 35, true, 60], ['Acconciatura cerimonie in 3D', 60, true, 75],
    ],
    Lavaggio: [
      ['Ricostruzione Strong Olaplex', 25, false, 30], ['Ricostruzione Lite Olaplex', 15, false, 20], ['Trattamento Olaplex', 10, false, 15],
      ['Trattamento al tartufo bianco', 15, false, 20], ['Trattamento purificante e curativo', 12, false, 20],
    ],
    Tecnico: [
      ['Colorazione ammoniacale', 25, false, 90, 20, 35], ['Colorazione senza ammoniaca', 30, false, 90, 20, 35], ['Colorazione in 10 minuti', 31, false, 45, 15, 10],
      ['Colorazione biologica', 35, false, 90, 20, 35], ['Tonalizzazione', 12, false, 45, 10, 20], ['Schiariture', 45, true, 150, 45, 45],
      ['Ondulazioni', 45, true, 120, 30, 30], ['Memorizzazione', 30, true, 90, 20, 30],
      ['Extension totale', 299, true, 180, 0, 0, false], ['Extension parziale', 150, true, 120, 0, 0, false],
    ],
    "Biocolorist's": [
      ['Colorazione alle erbe tintorie', 35, false, 105, 20, 45], ['Schiariture all’argilla', 55, true, 150, 45, 45], ['Bio Shampoo + Mask', 19.9, false, 30],
    ],
  },
};

// Operatori iniziali: i nomi dello staff non sono pubblicati sul sito, da completare dal gestionale.
const STAFF = [
  { name: 'Giosuè', role: 'Founder · Hair stylist', loc: 'sa', color: '#FF0035' },
  { name: 'Operatore Meta', role: 'Da completare', loc: 'meta', color: '#111111' },
];

const GALLERY = [
  ['/assets/gio/salone/panoramica.jpg', "Il salone di Sant'Agnello"],
  ['/assets/gio/salone/salone-1.jpg', 'Giò Parrucchieri'],
  ['/assets/gio/salone/salone-2.jpg', 'Il salone'],
  ['/assets/gio/salone/salone-3.jpg', "Parrucchiere a Sant'Agnello"],
  ['/assets/gio/salone/lavatesta.jpg', 'Poltrone lavatesta'],
  ['/assets/gio/salone/giosue.jpg', 'Giosuè in salone'],
];

const LOC_LABEL = { sa: "Sant'Agnello", meta: 'Meta' };

async function run() {
  const exists = await db.one('SELECT id FROM tenants WHERE slug=$1', [TENANT_SLUG]);
  if (exists) { log.info(`Tenant ${TENANT_SLUG} già presente: seed saltato`); return exists.id; }
  if (!process.env.ADMIN_PASSWORD) throw new Error('Imposta il Secret ADMIN_PASSWORD prima di creare l’accesso al gestionale.');
  return db.tx(async c => {
    const t = await c.one('INSERT INTO tenants(slug, name, settings, modules) VALUES ($1, $2, $3, $4) RETURNING id',
      [TENANT_SLUG, SETTINGS.brand.name, SETTINGS, { multi_location: true }]);
    const locIds = {};
    for (const l of LOCATIONS) {
      locIds[l.key] = (await c.one('INSERT INTO locations(tenant_id, name, address, phone, is_main) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [t.id, l.name, l.address, l.phone, l.main])).id;
    }
    const staffIds = {};
    for (const [sort, s] of STAFF.entries()) {
      staffIds[s.loc] = (await c.one(`INSERT INTO staff(tenant_id, location_id, name, role_title, color, schedule, sort) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [t.id, locIds[s.loc], s.name, s.role, s.color, HOURS, sort])).id;
    }
    let catSort = 0; let svcSort = 0;
    for (const loc of Object.keys(LISTINI)) {
      for (const [catName, rows] of Object.entries(LISTINI[loc])) {
        const cat = await c.one('INSERT INTO service_categories(tenant_id, name, audience, sort) VALUES ($1,$2,$3,$4) RETURNING id',
          [t.id, `${LOC_LABEL[loc]} · ${catName}`, 'donna', catSort++]);
        for (const [name, price, from, dur, ps = 0, pm = 0, online = true] of rows) {
          const svc = await c.one(`INSERT INTO services(tenant_id, category_id, audience, name, description, price_cents, price_from, duration_min,
                     processing_start_min, processing_min, buffer_min, online_bookable, staff_restricted, sort)
                     VALUES ($1,$2,'donna',$3,$4,$5,$6,$7,$8,$9,0,$10,true,$11) RETURNING id`,
            [t.id, cat.id, name, `Sede di ${LOC_LABEL[loc]}`, Math.round(price * 100), from, dur, ps, pm, online, svcSort++]);
          await c.query('INSERT INTO staff_services(staff_id, service_id, online_bookable) VALUES ($1,$2,true)', [staffIds[loc], svc.id]);
        }
      }
    }
    for (const [sort, [url, caption]] of GALLERY.entries()) {
      await c.query('INSERT INTO gallery(tenant_id, url, caption, sort, active) VALUES ($1,$2,$3,$4,true)', [t.id, url, caption, sort]);
    }
    await c.query(`INSERT INTO users(tenant_id, username, display_name, role, password_hash) VALUES ($1, $2, 'Giò Parrucchieri', 'admin', $3)`,
      [t.id, ADMIN_USERNAME, auth.hashPassword(process.env.ADMIN_PASSWORD)]);
    await notifications.ensureTemplates(t.id, c);
    log.info(`Seed completato: tenant ${SETTINGS.brand.name} (id ${t.id}); accesso amministratore inizializzato.`);
    return t.id;
  });
}

module.exports = { run, LISTINI, LOCATIONS };

if (require.main === module) {
  db.migrate().then(run).then(() => db.pool.end()).catch(e => { log.error('Seed fallito', e); process.exit(1); });
}
