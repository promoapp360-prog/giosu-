'use strict';
// Sito pubblico del salone: pagine generate lato server (SEO) con i dati del gestionale
const db = require('../lib/db');
const H = require('../lib/http');
const U = require('../lib/util');
const { publicCatalog } = require('./public-api');

const e = U.escapeHtml;
const DAYS = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
const GOOGLE_PLACE_URL = 'https://www.google.com/maps/place?hl=it&gl=IT&q=place_id:ChIJp9AMEkSZOxMRAlC6AuhwmIw';

// Testi e immagini del sito storico del salone (gioparrucchieri.com), di proprietà del salone.
const GIO = {
  title: 'Giò Parrucchieri',
  welcome: 'Benvenuta da',
  intro: 'Giò Parrucchieri, salone della penisola Sorrentina nato nel 2005 dall’intraprendenza e dalla passione di Giosuè D’Esposito.',
  founder: 'Giosuè D’Esposito',
  founderText: 'Ha frequentato l’Intercosmo con Luca Valli, ha acquisito nuove tecniche di taglio con la scuola di Parnazzini ed ha preso parte a master class di Tuula Kaunisto con Pivot Point.',
  salonsText: 'La conoscenza e la formazione costante di Gio’ Parrucchieri e gli studi effettuati sulla morfologia del viso ha fatto si che il suo stile non ruotasse intorno a mode passeggere. Le tendenze vengono applicate alla personalità di ogni donna valorizzando i suoi punti forza.',
  mission: 'La missione del nostro salone è creare un look che sia eternamente bello e che renda ogni donna sofisticata come un’icona senza tempo.',
  visitText: 'Scegli la sede a te più vicina e contattaci per fissare un appuntamento, non aspettiamo altro che prenderci cura dei tuoi capelli',
  services: [
    ['Capelli ricci', 'Consapevoli della fragilità e mancanza d’idratazione dei capelli ricci, usiamo per il loro trattamento i migliori principi attivi con risultati eccezionali'],
    ['Capelli lisci', 'Usiamo trattamenti specifici alla cheratina per una terapia che dona corposità e volume raddoppiati già dalla prima applicazione.'],
    ['Schiariture', 'Rimozione del colore tramite processo d’ossidazione, con risultati ottimali sia nella colorazione che nella struttura capillare'],
    ['Schiariture Mounir', 'Tecnica che ci consente di ottenere risultati unici sul mercato attraverso passaggi che riescono a soddisfare i sogni delle donne più esigenti.'],
    ['Colori', 'Le performance colorimetriche delle aziende prescelte ci consentono di spaziare dall’area Bio a quella cosmetica top, per risultati di prima categoria'],
  ],
  salonPhotos: [
    ['/assets/gio/salone/salone-1.jpg', 'Giò Parrucchieri'],
    ['/assets/gio/salone/panoramica.jpg', "Il salone di Sant'Agnello"],
    ['/assets/gio/salone/salone-2.jpg', 'Il salone'],
    ['/assets/gio/salone/salone-3.jpg', "Parrucchiere a Sant'Agnello"],
    ['/assets/gio/salone/lavatesta.jpg', 'Poltrone lavatesta'],
    ['/assets/gio/salone/giosue.jpg', 'Giosuè in salone'],
  ],
  beforeAfter: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  homeBeforeAfter: [8, 9, 7],
  brands: [['mounir', 'Mounir'], ['brand-1', 'Brand partner'], ['cloud-nine', 'Cloud Nine'], ['keune', 'Keune'], ['mowan', 'Mowan'], ['ghd', 'ghd'], ['olaplex', 'Olaplex'], ['brand-2', 'Brand partner'], ['brand-3', 'Brand partner']],
  // Le due sedi del salone (dati del sito storico e della scheda Google).
  salons: [
    { slug: 'santagnello', name: "Sant'Agnello", address: 'Corso Italia 72/74', city: "Sant'Agnello (NA)", zip: '80065', phone: '081 878 4742',
      maps: GOOGLE_PLACE_URL, mapsQuery: "Gio Parrucchieri Corso Italia 72 80065 Sant'Agnello", priceCategory: "Sant'Agnello",
      embed: 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3027.999650384499!2d14.393714415107143!3d40.629889679340934!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x133b99440e6a4bef%3A0x192ee0af33468480!2sCorso%20Italia%2C%2072%2C%2080065%20Sant%27Agnello%20NA!5e0!3m2!1sit!2sit!4v1613724805253!5m2!1sit!2sit' },
    { slug: 'meta', name: 'Meta', address: 'P.za Vittorio Veneto 12', city: 'Meta (NA)', zip: '80062', phone: '081 0571954',
      maps: 'https://www.google.com/maps/search/?api=1&query=Gio+Parrucchieri+Piazza+Vittorio+Veneto+12+Meta', mapsQuery: 'Piazza Vittorio Veneto 12 80062 Meta NA', priceCategory: 'Meta',
      embed: 'https://www.google.com/maps/embed?pb=!1m14!1m8!1m3!1d11945.226466702967!2d14.396068166735626!3d40.630017299358364!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x0%3A0x8c9870e802ba5002!2sGio%20Parrucchieri!5e0!3m2!1sit!2sit!4v1606472003673!5m2!1sit!2sit' },
  ],
};
const BA = n => [`/assets/gio/prima-dopo/${n}-prima.jpg`, `/assets/gio/prima-dopo/${n}-dopo.jpg`];
const SITE_FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,400;0,500;0,600;1,400;1,500&family=Poppins:wght@300;400;500;600&display=swap">';

function paragraphs(text) {
  return String(text || '').split(/\n{2,}/).map(p => {
    const t = p.trim();
    if (!t) return '';
    if (t.startsWith('## ')) return `<h2>${e(t.slice(3))}</h2>`;
    if (t.startsWith('### ')) return `<h3>${e(t.slice(4))}</h3>`;
    if (/^- /m.test(t)) return `<ul>${t.split('\n').map(l => `<li>${e(l.replace(/^- /, ''))}</li>`).join('')}</ul>`;
    return `<p>${e(t).replace(/\n/g, '<br>')}</p>`;
  }).join('');
}

function money(c, from) { return (from ? 'da ' : '') + U.euro(c); }
function serviceMoney(service){
  if(service.operator_pricing_only){
    const values=(service.operator_prices||[]).map(p=>p.price_cents);
    return values.length?money(Math.min(...values),true):'Prezzo da impostare';
  }
  return service.operator_prices?.length?'Prezzo per operatore':money(service.price_cents,service.price_from);
}
function dur(m) { return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` : `${m} min`; }
function hoursRows(hours) {
  return [1, 2, 3, 4, 5, 6, 0].map(d => {
    const l = hours[d] || hours[String(d)] || [];
    return `<tr><th>${DAYS[d]}</th><td>${l.length ? l.map(([a, b]) => `${a} – ${b}`).join(' · ') : '<span class="muted">Chiuso</span>'}</td></tr>`;
  }).join('');
}
function waUrl(n, text) { const p = U.normPhone(n); return p ? `https://wa.me/${p.replace('+', '')}${text ? '?text=' + encodeURIComponent(text) : ''}` : null; }
function telHref(n) { return `tel:${U.normPhone(n)}`; }

function logoDisplayName(b) { return b.name.trim(); }

function logoMarkup(b) {
  const label = logoDisplayName(b);
  if (b.logo_url) return `<img src="${e(b.logo_url)}" alt="${e(label)}" class="logo-img">`;
  // Logo ufficiale del salone.
  return `<img src="/assets/gio/logo.jpg?v=1" alt="${e(label)}" class="logo-img logo-official" width="215" height="160">`;
}

function bookBtn(label = 'Prenota on line', cls = '') {
  return `<a class="btn btn-primary btn-book${cls ? ' ' + cls : ''}" href="/prenota">${icon('calendar')} ${e(label)}</a>`;
}

function layout(t, { title, description, body, path = '/', bodyClass = '', scripts = [] }) {
  const s = t.settings; const b = s.brand; const c = s.contact;
  const fullTitle = title ? `${title} · ${b.name}` : `${b.name} – ${b.tagline}`;
  const phoneHref = c.phone ? telHref(c.phone) : null;
  const wa = waUrl(c.whatsapp || GIO.salons[0].phone, 'Salve, vorrei delle informazioni');
  const booking = t.modules.booking && s.booking.enabled;
  const hasMobileBookingBar = booking && !bodyClass.split(/\s+/).includes('page-book');
  const bodyClasses = [bodyClass, hasMobileBookingBar ? 'has-mobile-booking-bar' : ''].filter(Boolean).join(' ');
  const nav = [['/', 'Home'], ['/chi-siamo', 'Chi siamo'], ['/servizi', 'Servizi e listini'], ['/prima-e-dopo', 'Prima e Dopo'], ['/gallery', 'Gallery'], ['/contatti', 'Contatti']];
  if (booking) nav.push(['/prenota', 'Prenota on line', 'nav-book']);
  const googleUrl = s.site.google_maps_url || c.maps_url || GOOGLE_PLACE_URL;
  const ld = {
    '@context': 'https://schema.org', '@type': 'HairSalon', name: b.name, telephone: c.phone || undefined, image: s.site.hero_image || undefined,
    address: { '@type': 'PostalAddress', streetAddress: c.address, addressLocality: c.city, postalCode: c.zip, addressRegion: c.province, addressCountry: 'IT' },
    geo: c.lat ? { '@type': 'GeoCoordinates', latitude: c.lat, longitude: c.lng } : undefined,
    openingHoursSpecification: [0, 1, 2, 3, 4, 5, 6].flatMap(d => (s.hours[d] || []).map(([o, cl]) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d], opens: o, closes: cl }))),
    aggregateRating: s.site.google_rating ? { '@type': 'AggregateRating', ratingValue: s.site.google_rating, reviewCount: s.site.google_review_count } : undefined,
    sameAs: [c.instagram, c.facebook, c.youtube, c.tiktok].filter(Boolean),
  };
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${e(fullTitle)}</title><meta name="description" content="${e(description || s.site.seo_description || b.tagline)}">
<meta property="og:title" content="${e(fullTitle)}"><meta property="og:description" content="${e(description || s.site.seo_description || '')}">
${s.site.hero_image ? `<meta property="og:image" content="${e(s.site.hero_image)}">` : ''}<meta name="theme-color" content="#ffffff">
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="manifest" href="/manifest.webmanifest?v=4"><link rel="icon" href="${e(b.favicon_url || '/favicon.svg?v=6')}"><link rel="apple-touch-icon" href="/assets/pwa-icon-180.png?v=4">
${SITE_FONTS}<link rel="stylesheet" href="/assets/site.css?v=24">
<style>:root{--primary:${e(b.primary)};--accent:${e(b.accent)};--bg:${e(b.background)};--font-h:'${e(b.font_heading)}',Georgia,serif;--font-b:'${e(b.font_body)}',system-ui,sans-serif}</style>
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
</head><body class="${e(bodyClasses)}">
<a class="skip" href="#main">Vai al contenuto</a>
<header class="site-header gc-header"><div class="gc-header-inner">
  <span class="gc-header-side">${booking ? `<a class="gc-header-book" href="/prenota">${icon('calendar')}<span>Prenota</span></a>` : ''}</span>
  <a href="/" class="gc-logo" aria-label="${e(b.name)} – Home"><img src="/assets/gio/logo.jpg" alt="${e(b.name)}" width="300" height="190"></a>
  <span class="gc-header-side gc-header-right"><button class="menu-toggle gc-burger" aria-controls="main-nav" aria-expanded="false" aria-label="Apri menu"><span></span><span></span><span></span></button></span>
</div>
<nav class="main-nav gc-nav" id="main-nav" aria-label="Menu principale">${nav.map(([h, l, cls]) => `<a href="${h}"${cls ? ` class="${cls}"` : ''}${h === path ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
</header>
<main id="main">${body}</main>
<footer class="gc-footer" id="contatti-footer">
<section class="gc-social"><img class="gc-social-curve" src="/assets/gio/footer-curve.png" alt="" aria-hidden="true">
  <h2>Seguici sui Social</h2><span class="gc-line"></span>
  <div class="gc-social-icons">${c.facebook ? `<a href="${e(c.facebook)}" rel="noopener" target="_blank" aria-label="Facebook">${icon('facebook')}</a>` : ''}${c.instagram ? `<a href="${e(c.instagram)}" rel="noopener" target="_blank" aria-label="Instagram">${icon('instagram')}</a>` : ''}${c.youtube ? `<a href="${e(c.youtube)}" rel="noopener" target="_blank" aria-label="YouTube">${icon('youtube')}</a>` : ''}${c.tiktok ? `<a href="${e(c.tiktok)}" rel="noopener" target="_blank" aria-label="TikTok">${icon('tiktok')}</a>` : ''}<a href="${e(googleUrl)}" rel="noopener noreferrer" target="_blank" aria-label="Google">${icon('google')}</a></div>
  <img class="gc-social-curve gc-social-curve-bottom" src="/assets/gio/footer-curve.png" alt="" aria-hidden="true">
</section>
<p class="gc-footer-bar">${e(b.name)}© ${new Date().getFullYear()}${c.vat ? ` | P.IVA: ${e(c.vat)}` : ''} | <a href="/privacy">Privacy</a> e <a href="/cookie">Cookie Policy</a> | <a href="/termini">Condizioni</a> | Realizzato da <a href="https://promoapp.it" rel="noopener" target="_blank">PromoApp</a></p>
<div class="gio-footer-access"><a class="gio-footer-admin" href="/admin">
  ${icon('lock')}<span class="gio-footer-admin-copy"><strong>Accesso gestionale</strong><small>Area riservata allo staff</small></span><span class="gio-footer-admin-arrow" aria-hidden="true">›</span>
</a></div>
<p class="gc-footer-links"><a href="/area-clienti">Area clienti</a><button type="button" class="pwa-install-link" data-pwa-install hidden>Installa l’app ${e(logoDisplayName(b))}</button></p>
</footer>
${wa ? `<a class="gc-wa-float" href="${e(wa)}" target="_blank" rel="noopener" aria-label="Scrivici su WhatsApp">${icon('whatsapp')}</a>` : ''}
${booking ? `<div class="mobile-bar"><a class="btn btn-primary btn-book" href="/prenota">${icon('calendar')} Prenota on line</a>${wa ? `<a class="btn btn-wa" href="${e(wa)}" target="_blank" rel="noopener">${icon('whatsapp')}</a>` : ''}${phoneHref ? `<a class="btn btn-ghost" href="${phoneHref}">${icon('phone')}</a>` : ''}</div>` : ''}
<script src="/assets/site.js?v=3" defer></script>${scripts.map(s => `<script src="${s}" defer></script>`).join('')}
</body></html>`;
}

const ICONS = {
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.7.6a2 2 0 0 1 1.7 2z"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  whatsapp: '<path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.5L3 21l2-5.5A8.4 8.4 0 1 1 21 11.5z"/><path d="M9 9.5c.3 1.6 1.7 3.6 3.6 4.4l1.2-1 1.8.8-.4 1.6c-3 .3-6.5-2.8-6.9-5.8l1.5-.6.9 1.6z"/>',
  instagram: '<rect x="2" y="2" width="20" height="20" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".8"/>',
  facebook: '<path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>',
  youtube: '<rect x="2" y="5" width="20" height="14" rx="4"/><path d="m10 9 5 3-5 3z"/>',
  tiktok: '<path d="M9 12a4 4 0 1 0 4 4V2a5 5 0 0 0 5 5"/>',
  pin: '<path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  star: '<path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 7 10 7 10-7"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3"/>',
  google: '<path d="M20.5 12.2c0-.6-.1-1.2-.2-1.7H12v3.4h4.8a4.1 4.1 0 0 1-1.8 2.7 5.2 5.2 0 1 1-1.5-9.1l2.4-2.4A8.6 8.6 0 1 0 12 20.6c5 0 8.5-3.5 8.5-8.4z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
};
function icon(n) { return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`; }

function head(script, title, text, cls = '') {
  return `<div class="gio-head${cls ? ' ' + cls : ''}"><p class="gio-script">${e(script)}</p><h2>${e(title)}</h2>${text ? `<p class="gio-lead">${e(text)}</p>` : ''}</div>`;
}
function beforeAfterPair(n) {
  const [before, after] = BA(n);
  return `<figure class="gio-ba"><div><img src="${before}" alt="Prima" loading="lazy" width="960" height="1280"><span>Prima</span></div><div><img src="${after}" alt="Dopo" loading="lazy" width="960" height="1280"><span>Dopo</span></div></figure>`;
}
function salonCards(withMaps = false, booking = false) {
  return `<div class="gio-salons">${GIO.salons.map(x => `<article class="gio-salon" id="sede-${x.slug}">
    ${withMaps ? `<div class="gio-map"><iframe title="Mappa del salone di ${e(x.name)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${encodeURIComponent(x.mapsQuery)}&output=embed"></iframe></div>` : ''}
    <p class="gio-script">Salone di</p><h3>${e(x.name)}</h3>
    <p class="contact-line">${icon('pin')} <span>${e(x.address)}, ${e(x.zip)} ${e(x.city)}</span></p>
    <p class="contact-line">${icon('phone')} <a href="${telHref(x.phone)}">${e(x.phone)}</a></p>
    <p class="gio-salon-actions"><a class="btn btn-outline" href="${e(x.maps)}" target="_blank" rel="noopener noreferrer">Apri in Maps</a><a class="btn btn-outline" href="/servizi#${x.slug}">Listino ${e(x.name)}</a>${booking ? `<a class="btn btn-primary btn-book" href="/prenota?sede=${x.slug}">Prenota a ${e(x.name)}</a>` : ''}</p>
  </article>`).join('')}</div>`;
}

function gcHead(script, title, text, cls = '') {
  return `<div class="gc-head${cls ? ' ' + cls : ''}"><p class="gc-script">${e(script)}</p><h2>${e(title)}</h2><span class="gc-line"></span>${text ? `<p class="gc-lead">${e(text)}</p>` : ''}</div>`;
}
// Prima e dopo da trascinare, come sul sito storico.
function gcCompare(n) {
  const [before, after] = BA(n);
  return `<figure class="gc-compare" style="--pos:50%"><img src="${after}" alt="Dopo" loading="lazy" width="960" height="1280"><div class="gc-compare-before"><img src="${before}" alt="Prima" loading="lazy" width="960" height="1280"></div>
  <span class="gc-compare-handle" aria-hidden="true"></span><input type="range" min="0" max="100" value="50" aria-label="Confronta prima e dopo"></figure>`;
}

async function home(t) {
  const s = t.settings;
  const promos = s.site.show_promotions && t.modules.marketing ? await db.many(`SELECT title, description, kind, value, code, ends_on FROM promotions WHERE tenant_id=$1 AND active AND public AND NOT birthday
      AND (starts_on IS NULL OR starts_on <= $2) AND (ends_on IS NULL OR ends_on >= $2) ORDER BY id DESC LIMIT 6`, [t.id, U.todayLocal()]) : [];
  const reviews = s.site.show_reviews && t.modules.reviews ? await db.many('SELECT author, rating, body FROM reviews WHERE tenant_id=$1 AND approved ORDER BY created_at DESC LIMIT 6', [t.id]) : [];
  const c = s.contact;
  const booking = t.modules.booking && s.booking.enabled;
  const googleRating = Number(s.site.google_rating || 0).toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const googleReviewCount = Number(s.site.google_review_count || 0).toLocaleString('it-IT');
  const waSalon = waUrl(c.whatsapp || GIO.salons[0].phone, '');
  const body = `
<section class="gc-hero" aria-label="${e(GIO.title)}">
  <div class="gc-hero-stage"><img class="gc-hero-woman" src="/assets/gio/home/hero-woman.png" alt="" width="821" height="782" fetchpriority="high">
  <div class="gc-hero-copy"><h1>${e(s.site.hero_title && s.site.hero_title !== GIO.title ? s.site.hero_title : 'Prenditi cura dei tuoi capelli')}</h1>
  <a class="gc-btn" href="${booking ? '/prenota' : '#benvenuta'}">${booking ? 'Prenota da Giò Parrucchieri' : 'Scegli Giò Parrucchieri'}</a></div>
  <a class="gc-hero-down" href="#benvenuta" aria-label="Scorri giù">${icon('chevron')}</a></div>
</section>

<section class="gc-section gc-welcome" id="benvenuta">${gcHead(GIO.welcome, GIO.title, s.site.hero_subtitle || GIO.intro)}</section>

<section class="gc-founder" id="founder"><div class="gc-wrap gc-founder-grid">
  <div class="gc-founder-text">${gcHead('Founder', GIO.founder, GIO.founderText, 'gc-head-sm')}<a class="gc-btn gc-btn-block" href="/chi-siamo">Scopri di più</a></div>
  <div class="gc-founder-video"><video controls playsinline preload="metadata" src="/assets/gio/home/founder.mp4#t=0.5" aria-label="Video di presentazione"></video></div>
</div></section>

<section class="gc-section gc-salons">${gcHead('I nostri', 'Saloni', GIO.salonsText)}
  <div class="gc-strip">${GIO.salonPhotos.map(([src, alt]) => `<a href="/gallery"><img src="${src}" alt="${e(alt)}" loading="lazy"></a>`).join('')}</div>
</section>

<section class="gc-section">${gcHead('Choose your style', 'Prima e Dopo', GIO.mission)}
  <div class="gc-wrap"><div class="gc-ba-grid">${GIO.homeBeforeAfter.map(gcCompare).join('')}</div>
  <a class="gc-btn gc-btn-wide" href="/prima-e-dopo">Vedi tutti</a></div>
</section>

<section class="gc-services"><img class="gc-notch" src="/assets/gio/home/over-curve.png" alt="" aria-hidden="true">
  ${gcHead('Find your colour, find yourself', 'Servizi', GIO.mission)}
  <div class="gc-wrap gc-services-grid">${GIO.services.map(([n, d]) => `<article><h4>${e(n)}</h4><p>${e(d)}</p></article>`).join('')}</div>
  <p class="gc-center"><a class="gc-btn" href="/servizi">Listini e prezzi</a></p>
  <div class="gc-brands" aria-label="I marchi che usiamo"><div class="gc-brands-track">${[...GIO.brands, ...GIO.brands].map(([f, alt], i) => `<img src="/assets/gio/brand/${f}.png" alt="${i < GIO.brands.length ? e(alt) : ''}" loading="lazy" width="300" height="200">`).join('')}</div></div>
</section>

${promos.length ? `<section class="gc-section"><div class="gc-wrap">${gcHead('Offerte', 'Promozioni attive', '')}<div class="card-grid">
${promos.map(p => `<article class="promo-card"><div class="promo-value">${p.kind === 'percent' ? `-${+p.value}%` : `-${U.euro(p.value * 100)}`}</div><h3>${e(p.title)}</h3>${p.description ? `<p>${e(p.description)}</p>` : ''}
${p.code ? `<p class="small">Codice: <strong>${e(p.code)}</strong></p>` : ''}${p.ends_on ? `<p class="small muted">Valida fino al ${new Date(p.ends_on + 'T12:00:00Z').toLocaleDateString('it-IT')}</p>` : ''}</article>`).join('')}</div></div></section>` : ''}

${reviews.length ? `<section class="gc-section"><div class="gc-wrap">${gcHead('Dicono di noi', 'Recensioni', '')}<div class="card-grid">
${reviews.map(r => `<blockquote class="review"><div class="stars" aria-label="${r.rating} su 5">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</div><p>${e(r.body)}</p><cite>${e(r.author)}</cite></blockquote>`).join('')}</div></div></section>` : ''}

<section class="gc-section gc-booking" id="richiedi">${gcHead('Treat Yourself', 'Richiedi appuntamento', '')}
  <form class="gc-wrap gc-form" data-wa="${e(waSalon || '')}">
    <input name="nome" placeholder="Nome" aria-label="Nome" required autocomplete="name">
    <input name="numero" placeholder="Numero" aria-label="Numero di telefono" required inputmode="tel" autocomplete="tel">
    <input name="email" type="email" placeholder="Email" aria-label="Email" autocomplete="email">
    <input name="data" placeholder="Data appuntamento" aria-label="Data appuntamento" onfocus="this.type='date'">
    <select name="sede" aria-label="Sede">${GIO.salons.map(x => `<option>${e(x.name)}</option>`).join('')}</select>
    <textarea name="messaggio" placeholder="Messaggio" aria-label="Messaggio" rows="4"></textarea>
    <label class="gc-privacy"><input type="checkbox" required> Ho letto l’<a href="/privacy">informativa sulla privacy</a> e acconsento al trattamento dei miei dati personali.</label>
    <button class="gc-btn gc-btn-wide" type="submit">Fatti richiamare</button>
    ${booking ? `<p class="gc-center gc-or">oppure <a href="/prenota">prenota on line</a>: scegli servizio, giorno e orario e la conferma arriva subito.</p>` : ''}
  </form>
</section>

<section class="gc-section gc-visit">${gcHead('Our salons', 'Vieni a trovarci', GIO.visitText)}
  <div class="gc-wrap gc-visit-grid">${GIO.salons.map(x => `<article class="gc-visit-card" id="sede-${x.slug}">
    <iframe title="Mappa del salone di ${e(x.name)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="${e(x.embed || `https://www.google.com/maps?q=${encodeURIComponent(x.mapsQuery)}&output=embed`)}"></iframe>
    <p>${e(x.address)},<br>${e(x.city)}<br><a href="${telHref(x.phone)}">${e(x.phone)}</a></p>
    <p class="gc-visit-links"><a href="${e(x.maps)}" target="_blank" rel="noopener noreferrer">Indicazioni</a> · <a href="/servizi#${x.slug}">Listino</a>${booking ? ` · <a href="/prenota?sede=${x.slug}">Prenota</a>` : ''}</p>
  </article>`).join('')}</div>
</section>`;
  return layout(t, { body, path: '/' });
}

async function services(t) {
  const cat = await publicCatalog(t);
  const booking = t.modules.booking && t.settings.booking.enabled;
  const groups = GIO.salons.map(x => ({ ...x, cats: cat.categories.filter(k => k.name.startsWith(x.priceCategory + ' ·')) }));
  const used = new Set(groups.flatMap(g => g.cats.map(k => k.id)));
  const others = cat.categories.filter(k => !used.has(k.id));
  const block = (id, title, cats, extraUncategorized) => {
    const rows = cats.concat(extraUncategorized ? [{ id: null, name: 'Altri servizi' }] : []).map(k => {
      const list = cat.services.filter(x => x.category_id === k.id || (k.id === null && !cat.categories.some(q => q.id === x.category_id)));
      if (!list.length) return '';
      const label = k.name.includes(' · ') ? k.name.split(' · ').slice(1).join(' · ') : k.name;
      return `<details class="mt-service-category" open><summary><span>${e(label)}</span><span class="mt-service-count">${list.length} ${list.length === 1 ? 'servizio' : 'servizi'}</span></summary><div class="service-list">${list.map(x => `<article class="service-row"><div><h4>${e(x.name)}</h4>
        <span class="small muted">${icon('clock')} ${dur(x.duration_min)}</span></div><div class="service-side"><strong>${serviceMoney(x)}</strong>
        ${booking && x.online_bookable ? `<a class="btn btn-sm btn-ghost" href="/prenota?servizio=${x.id}">Prenota</a>` : ''}</div></article>`).join('')}</div></details>`;
    }).join('');
    return rows ? `<div class="aud-block" id="${id}"><p class="gio-script">Listino sede di</p><h2>${e(title)}</h2>${rows}</div>` : '';
  };
  const body = `<section class="gio-pagehead"><div class="wrap center"><p class="gio-script">Find your colour, find yourself</p><h1>Servizi e listini</h1><p class="gio-lead">${e(GIO.mission)}</p>
  <nav class="tabs">${GIO.salons.map(x => `<a href="#${x.slug}">${e(x.name)}</a>`).join('')}</nav></div></section>
  <section class="gio-section gio-soft"><div class="wrap"><div class="gio-services">${GIO.services.map(([n, d]) => `<article class="gio-service">${icon('scissors')}<h3>${e(n)}</h3><p>${e(d)}</p></article>`).join('')}</div></div></section>
  <section class="gio-section"><div class="wrap narrow">
  <p class="small muted center">A.P.D. = a partire da: per i trattamenti tecnici il prezzo definitivo dipende da lunghezza e quantità dei capelli.</p>
  ${groups.map((g, i) => block(g.slug, g.name, g.cats, false)).join('')}${block('altri', 'Altri servizi', others, true)}
  ${booking ? `<p class="center">${bookBtn()}</p>` : ''}</div></section>`;
  return layout(t, { title: 'Servizi e listini', description: `Listini prezzi di ${t.settings.brand.name}: sedi di Sant'Agnello e Meta.`, body, path: '/servizi' });
}

function aboutPage(t) {
  const booking = t.modules.booking && t.settings.booking.enabled;
  const body = `<section class="gio-pagehead"><div class="wrap center"><p class="gio-script">${e(GIO.welcome)}</p><h1>${e(GIO.title)}</h1><p class="gio-lead">${e(GIO.intro)}</p></div></section>
  <section class="gio-section"><div class="wrap gio-split">
  <div class="gio-photo"><img src="/assets/gio/salone/giosue.jpg" alt="Giosuè D’Esposito" width="830" height="359"></div>
  <div><p class="gio-script">Founder</p><h2>${e(GIO.founder)}</h2><p class="gio-lead">${e(GIO.founderText)}</p><p>${e(GIO.salonsText)}</p>${booking ? bookBtn() : ''}</div></div></section>
  <section class="gio-section gio-soft"><div class="wrap">${head('I nostri', 'Saloni', GIO.mission, 'center')}${salonCards(false)}</div></section>`;
  return layout(t, { title: 'Chi siamo', description: GIO.intro, body, path: '/chi-siamo' });
}

function beforeAfterPage(t) {
  const booking = t.modules.booking && t.settings.booking.enabled;
  const body = `<section class="gio-pagehead"><div class="wrap center"><p class="gio-script">Choose your style</p><h1>Prima e Dopo</h1><p class="gio-lead">${e(GIO.mission)}</p></div></section>
  <section class="gio-section gio-soft"><div class="wrap"><div class="gio-ba-grid">${GIO.beforeAfter.map(beforeAfterPair).join('')}</div>
  ${booking ? `<p class="center">${bookBtn()}</p>` : ''}</div></section>`;
  return layout(t, { title: 'Prima e Dopo', description: GIO.mission, body, path: '/prima-e-dopo' });
}

async function galleryPage(t) {
  const rows = t.modules.gallery ? await db.many('SELECT url, caption FROM gallery WHERE tenant_id=$1 AND active ORDER BY sort, id LIMIT 60', [t.id]) : [];
  const seen = new Set();
  const items = rows.concat(GIO.salonPhotos.map(([url, caption]) => ({ url, caption }))).filter(g => !seen.has(g.url) && seen.add(g.url));
  const body = `<section class="gio-pagehead"><div class="wrap center"><p class="gio-script">I nostri</p><h1>Gallery</h1><p class="gio-lead">${e(GIO.salonsText)}</p></div></section>
  <section class="gio-section gio-soft"><div class="wrap"><div class="mt-gallery">${items.map(g => `<a href="${e(g.url)}" target="_blank" rel="noopener"><img src="${e(g.url)}" alt="${e(g.caption || 'Giò Parrucchieri')}" loading="lazy"></a>`).join('')}</div></div></section>`;
  return layout(t, { title: 'Gallery', description: GIO.salonsText, body, path: '/gallery' });
}

function contactPage(t) {
  const s = t.settings; const c = s.contact;
  const booking = t.modules.booking && s.booking.enabled;
  const body = `<section class="gio-pagehead"><div class="wrap center"><p class="gio-script">Info e prenotazioni</p><h1>Contatti</h1><p class="gio-lead">Non esitare a contattarci per richiedere informazioni o per prenotare il tuo appuntamento.</p>
  ${booking ? bookBtn() : ''}</div></section>
  <section class="gio-section gio-soft"><div class="wrap">${salonCards(true, booking)}</div></section>
  <section class="gio-section"><div class="wrap narrow center"><p class="gio-script">Orari</p><h2>Quando siamo aperti</h2><table class="hours">${hoursRows(s.hours)}</table>
  ${c.whatsapp ? `<p class="contact-line">${icon('whatsapp')} <a href="${e(waUrl(c.whatsapp, 'Ciao!'))}" target="_blank" rel="noopener">Scrivici su WhatsApp</a></p>` : ''}
  ${c.email ? `<p class="contact-line">${icon('mail')} <a href="mailto:${e(c.email)}">${e(c.email)}</a></p>` : ''}</div></section>`;
  return layout(t, { title: 'Contatti', description: `Contatti e orari di ${s.brand.name}: Sant'Agnello e Meta.`, body, path: '/contatti' });
}

function bookPage(t) {
  if (!(t.modules.booking && t.settings.booking.enabled)) {
    return layout(t, { title: 'Prenota', body: `<section class="page-head"><div class="wrap"><h1>Prenotazioni</h1><p class="lead">Le prenotazioni online sono momentaneamente disattivate. Chiamaci: Sant'Agnello ${e(GIO.salons[0].phone)} · Meta ${e(GIO.salons[1].phone)}.</p></div></section>` });
  }
  const body = `<section class="page-head compact"><div class="wrap"><p class="eyebrow">Prenotazione online</p><h1>Prenota il tuo appuntamento</h1><p class="small muted">Scegli il salone, poi servizi, giorno e orario.</p></div></section>
  <section class="section"><div class="wrap narrow"><div id="booking-app" class="booking-app" aria-live="polite"><div class="loading">Caricamento…</div></div>
  <noscript><p>Per prenotare online è necessario JavaScript. In alternativa chiamaci al ${e(t.settings.contact.phone)}.</p></noscript></div></section>`;
  return layout(t, { title: 'Prenota on line', description: `Prenota online da ${t.settings.brand.name}: scegli servizio, giorno e orario disponibili.`, body, path: '/prenota', bodyClass: 'page-book', scripts: ['/assets/booking.js?v=10'] });
}

function managePage(t) {
  const body = `<section class="page-head compact"><div class="wrap"><p class="eyebrow">La tua prenotazione</p><h1>Gestisci prenotazione</h1></div></section>
  <section class="section"><div class="wrap narrow"><div id="manage-app" class="booking-app" aria-live="polite"><div class="loading">Caricamento…</div></div></div></section>`;
  return layout(t, { title: 'La tua prenotazione', body, bodyClass: 'page-book', scripts: ['/assets/booking.js?v=10'] });
}

function waitlistInvitePage(t) {
  const body = `<section class="page-head compact"><div class="wrap"><p class="eyebrow">Lista d’attesa</p><h1>Conferma il posto</h1></div></section>
  <section class="section"><div class="wrap narrow"><div id="waitlist-invite-app" class="booking-app" aria-live="polite"><div class="loading">Caricamento…</div></div></div></section>`;
  return layout(t, { title: 'Conferma il posto', body, bodyClass: 'page-book', scripts: ['/assets/booking.js?v=10'] });
}

function legal(t, kind) {
  const s = t.settings; const c = s.contact;
  const owner = c.legal_name || s.brand.name;
  const addr = [c.address, c.zip, c.city, c.province].filter(Boolean).join(' ');
  const defaults = {
    privacy: `## Informativa sul trattamento dei dati personali\n\nAi sensi degli artt. 13 e 14 del Regolamento (UE) 2016/679 (GDPR).\n\n### Titolare del trattamento\n\n${owner}, ${addr}${c.vat ? ', P.IVA ' + c.vat : ''}. Contatti: ${[c.phone, c.email].filter(Boolean).join(' – ')}.\n\n### Dati trattati e finalità\n\n- Dati di contatto (nome, cognome, telefono, email) per gestire prenotazioni, promemoria e comunicazioni di servizio (base giuridica: esecuzione di un contratto o di misure precontrattuali).\n- Dati relativi ai trattamenti eseguiti, preferenze e note tecniche (es. formule colore) per erogare il servizio richiesto (base giuridica: contratto).\n- Data di nascita e recapiti per comunicazioni promozionali e auguri, solo con il tuo consenso facoltativo e revocabile (base giuridica: consenso).\n- Fotografie prima/dopo, solo con specifico consenso.\n- Dati contabili per adempimenti fiscali (base giuridica: obbligo di legge).\n\n### Conservazione\n\nI dati sono conservati per il tempo necessario alla gestione del rapporto e, per i dati contabili, per i termini previsti dalla legge. I dati per finalità promozionali sono conservati fino alla revoca del consenso.\n\n### Destinatari\n\nFornitori che supportano il salone nella gestione del software (hosting, invio email/WhatsApp), nominati responsabili del trattamento. I dati non sono diffusi.\n\n### I tuoi diritti\n\nPuoi chiedere in qualsiasi momento accesso, rettifica, cancellazione, limitazione, portabilità dei dati e opporti al trattamento, oltre a revocare i consensi, contattando il titolare. Hai diritto di proporre reclamo al Garante per la protezione dei dati personali (www.garanteprivacy.it).`,
    cookie: `## Cookie policy\n\nQuesto sito utilizza cookie tecnici necessari al funzionamento (ad esempio per mantenere l’accesso all’area riservata). Non utilizziamo cookie di profilazione o di marketing.\n\nLa pagina Contatti incorpora mappe di Google Maps. Quando visualizzi questi contenuti, Google può ricevere dati di navigazione e impostare cookie secondo la propria informativa. I caratteri tipografici sono forniti da Google Fonts.\n\nPuoi gestire o eliminare i cookie dalle impostazioni del tuo browser.`,
    termini: `## Condizioni di prenotazione\n\n${s.booking.terms}\n\nLa prenotazione online è gratuita. In caso di mancata presentazione senza preavviso il salone potrà richiedere conferma telefonica per le prenotazioni successive.${s.booking.no_show_policy ? '\n\n' + s.booking.no_show_policy : ''}\n\nI prezzi indicati sul sito sono indicativi e possono variare in base alla lunghezza dei capelli e ai prodotti utilizzati.`,
  };
  const text = (kind === 'privacy' ? s.site.privacy_html : kind === 'cookie' ? s.site.cookie_html : s.site.terms_html) || defaults[kind];
  const title = { privacy: 'Privacy', cookie: 'Cookie', termini: 'Condizioni di prenotazione' }[kind];
  return layout(t, { title, body: `<section class="section"><div class="wrap narrow legal">${paragraphs(text)}</div></section>`, path: '/' + kind });
}

function manifest(t, app = 'site') {
  const b = t.settings.brand;
  const label = logoDisplayName(b);
  const admin = app === 'admin';
  return JSON.stringify({
    id: admin ? '/admin/' : '/',
    name: admin ? `${label} · Gestionale` : label,
    short_name: admin ? 'Giò Admin' : 'Giò',
    start_url: admin ? '/admin/' : '/', scope: '/', display: 'standalone', background_color: '#ffffff', theme_color: '#ffffff', lang: 'it',
    icons: [
      { src: '/assets/pwa-icon-192.png?v=4', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/assets/pwa-icon-512.png?v=4', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
    shortcuts: admin
      ? [{ name: 'Agenda', url: '/admin/#/agenda' }, { name: 'Apri il sito', url: '/' }]
      : [{ name: 'Prenota', url: '/prenota' }, { name: 'Servizi e listini', url: '/servizi' }],
  });
}

async function render(req, res, pathname) {
  const t = req.tenant;
  if (pathname === '/manifest.webmanifest') return H.send(res, 200, manifest(t, req.query.app), { 'Content-Type': 'application/manifest+json' });
  if (pathname === '/robots.txt') return H.send(res, 200, `User-agent: *\nDisallow: /admin\nDisallow: /api\nDisallow: /area-clienti\nDisallow: /prenotazione/\nDisallow: /lista-attesa/\nSitemap: https://${req.headers.host}/sitemap.xml\n`, { 'Content-Type': 'text/plain' });
  if (pathname === '/area-clienti' || pathname === '/area-clienti/') {
    return H.send(res, 200, require('./customer-page')(t), {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive',
    });
  }
  if (pathname === '/sitemap.xml') {
    const base = `https://${req.headers.host}`;
    return H.send(res, 200, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/chi-siamo', '/servizi', '/prima-e-dopo', '/gallery', '/contatti', '/prenota', '/privacy'].map(p => `<url><loc>${base}${p}</loc></url>`).join('')}</urlset>`, { 'Content-Type': 'application/xml' });
  }
  let page;
  if (pathname === '/' || pathname === '/index.html') page = await home(t);
  else if (pathname === '/servizi') page = await services(t);
  else if (pathname === '/chi-siamo') page = aboutPage(t);
  else if (pathname === '/prima-e-dopo') page = beforeAfterPage(t);
  else if (pathname === '/gallery') page = await galleryPage(t);
  else if (pathname === '/contatti') page = contactPage(t);
  else if (pathname === '/prenota') page = bookPage(t);
  else if (/^\/prenotazione\/[\w-]{10,64}$/.test(pathname)) page = managePage(t);
  else if (/^\/lista-attesa\/[\w-]{32,64}$/.test(pathname)) page = waitlistInvitePage(t);
  else if (['/privacy', '/cookie', '/termini'].includes(pathname)) page = legal(t, pathname.slice(1));
  else return errorPage(req, res, 404, 'Pagina non trovata');
  H.html(res, 200, page, req);
}

function errorPage(req, res, status, message) {
  const t = req.tenant;
  if (!t) return H.html(res, status, `<h1>${status}</h1><p>${e(message)}</p>`);
  H.html(res, status, layout(t, { title: String(status), body: `<section class="section"><div class="wrap narrow center"><h1>${status === 404 ? 'Pagina non trovata' : 'Ops!'}</h1><p class="lead">${e(message)}</p><a class="btn btn-primary" href="/">Torna alla home</a></div></section>` }), req);
}

module.exports = { render, errorPage };
