'use strict';
const { escapeHtml: e } = require('../lib/util');
module.exports = function page(tenant) {
  const name = String(tenant.settings.brand.name || '').trim();
  return `<!doctype html><html lang="it"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#191a18"><title>Area clienti · ${e(name)}</title>
<link rel="icon" href="/favicon.svg?v=5"><link rel="manifest" href="/manifest.webmanifest?v=3"><link rel="apple-touch-icon" href="/assets/pwa-icon-180.png?v=3"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/customer.css?v=2"><script src="/assets/customer.js?v=1" defer></script></head>
<body><a class="skip" href="#customer-main">Vai al contenuto</a>
<header class="client-header"><a class="client-brand" href="/area-clienti"><img src="/assets/gio/logo.jpg?v=1" alt="" width="215" height="160"><span>${e(name)}<small>AREA CLIENTI</small></span></a><a class="site-link" href="/">Torna al sito</a></header>
<main id="customer-main"><div id="customer-root" aria-busy="true"><p>Caricamento dell’area clienti…</p></div>
<noscript>Attiva JavaScript per accedere ai tuoi appuntamenti.</noscript></main>
<footer class="client-footer"><p><a href="/privacy">Privacy</a> · <a href="/termini">Condizioni di prenotazione</a> · <a href="https://promoapp.it" target="_blank" rel="noopener">Sviluppato da PromoApp</a></p></footer>
<div id="customer-feedback" role="status" aria-live="polite"></div><dialog id="customer-dialog" aria-labelledby="customer-dialog-title"></dialog></body></html>`;
};
