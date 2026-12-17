'use strict';
// Sito pubblico: accesso staff distinguibile dal menu pubblico e mantenuto nel footer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('sito pubblico: menu, pagine e foto del salone', () => {
  const site = read('server/routes/site.js');
  for (const label of ['Chi siamo', 'Servizi e listini', 'Prima e Dopo', 'Gallery', 'Contatti', 'Prenota on line']) assert.ok(site.includes(`'${label}'`), `voce di menu ${label}`);
  const navStart = site.indexOf('const nav =');
  const navEnd = site.indexOf('const googleUrl', navStart);
  assert.doesNotMatch(site.slice(navStart, navEnd), /\/admin|Area gestionale/);
  for (const p of ['/chi-siamo', '/prima-e-dopo', '/gallery', '/contatti']) assert.ok(site.includes(`pathname === '${p}'`), `pagina ${p}`);
  const footerStart = site.indexOf('<footer class="gio-footer"');
  const footer = site.slice(footerStart, site.indexOf('</footer>', footerStart));
  assert.match(footer, /<a class="gio-footer-admin" href="\/admin">/);
  assert.match(footer, /Accesso gestionale/);
  assert.match(footer, /Area riservata allo staff/);
  assert.match(footer, /href="\/area-clienti">Area clienti/);
  assert.doesNotMatch(footer, /href="\/admin">Area gestionale/);
  assert.ok(!site.includes('Prenota ora'), 'il pulsante si chiama Prenota on line');
  const css = read('public/assets/site.css');
  assert.ok(css.includes('--gio-red:#FF0035'), 'rosso del pulsante Prenota on line come sul sito storico');
  assert.match(css, /\.btn-primary,\.btn-book[^{]*\{background:var\(--gio-red\)/);
  assert.match(site, /\/assets\/site\.css\?v=23/);
  assert.match(site, /mt-service-category/);
  assert.match(css, /body\.has-mobile-booking-bar main/);
  const booking = read('public/assets/booking.js');
  assert.match(booking, /booking-service-group/);
  assert.match(booking, /openCategories/);
  assert.match(read('public/sw.js'), /gio-pwa-v2/);
  for (const m of site.matchAll(/'(\/assets\/gio\/[\w\/.-]+\.(?:jpg|png))'/g)) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', m[1])), `foto ${m[1]}`);
  for (let n = 1; n <= 9; n++) for (const k of ['prima', 'dopo']) assert.ok(fs.existsSync(path.join(__dirname, '..', `public/assets/gio/prima-dopo/${n}-${k}.jpg`)), `prima/dopo ${n}`);
});
