// Promemoria WhatsApp come su B-Vanity: icona sull'appuntamento con il numero di invii.
// Apre la chat del cliente con il messaggio già scritto; l'invio lo fa il salone dal suo WhatsApp.
import { h, post, state, longDate, localParts, fmtTime, cached, icon } from '../lib.js';

let locations = [];
cached('locations', '/api/admin/r/locations').then(l => { locations = Array.isArray(l) ? l : []; }).catch(() => {});

export function whatsappReminderLink(a) {
  const num = String(a.phone || '').replace(/[^\d]/g, '').replace(/^00/, '');
  if (num.length < 8) return null;
  const loc = locations.find(l => l.id === a.location_id);
  const sede = loc ? String(loc.name || '').split(/\s+[–-]\s+/).pop() : '';
  const brand = state.tenant?.name || (loc ? String(loc.name || '').split(/\s+[–-]\s+/)[0] : 'il salone');
  const servizi = (a.services || []).map(s => s.name).filter((n, i, l) => n && l.indexOf(n) === i).join(', ');
  const text = `Ciao ${a.first_name || ''}, ti ricordiamo l'appuntamento da ${brand}${sede ? ' a ' + sede : ''} ${longDate(localParts(a.starts_at).date).replace(/ \d{4}$/, '')} alle ${fmtTime(a.starts_at)}${servizi ? ' per ' + servizi : ''}. Se non puoi venire avvisaci, grazie! A presto`;
  return `https://wa.me/${num.length <= 10 ? '39' + num : num}?text=${encodeURIComponent(text.replace(/\s+/g, ' ').trim())}`;
}

// Icona + contatore. Il click non apre la scheda né trascina l'appuntamento.
export function whatsappReminderBadge(a, { onSent, label = '' } = {}) {
  if (state.me?.role === 'base' || ['cancellato', 'assente'].includes(a.status)) return null;
  const link = whatsappReminderLink(a);
  if (!link) return null;
  const count = h('span', { class: 'wa-count', text: String(a.wa_reminders || 0) });
  const stop = e => e.stopPropagation();
  const el = h('a', { class: 'wa-badge', href: link, target: '_blank', rel: 'noopener', title: 'Invia promemoria su WhatsApp', 'aria-label': `Invia promemoria su WhatsApp (inviati: ${a.wa_reminders || 0})`,
    onpointerdown: stop, onmousedown: stop, ontouchstart: stop,
    onclick: e => {
      e.stopPropagation();
      post(`/api/admin/appointments/${a.id}/whatsapp-reminder`, {}).then(r => {
        a.wa_reminders = r.wa_reminders; count.textContent = String(r.wa_reminders);
        onSent && onSent(r.wa_reminders);
      }).catch(() => {});
    } }, h('span', { class: 'wa-ic' }, icon('whatsapp')), label ? h('span', { class: 'wa-label', text: label }) : null, count);
  return el;
}
