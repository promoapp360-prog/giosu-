import { h, icon } from '../lib.js';

const DOT_COLORS = ['#a1ce33', '#21b346', '#f11a1f', '#499ed3', '#e75ca2', '#f7cd09'];
function hash(value) { let n = 0; for (const ch of String(value)) n = (n * 31 + ch.charCodeAt(0)) >>> 0; return n; }

// Box identico all'agenda del salone attuale:
// - Box da 15 min (29 px): UNA sola riga centrata in verticale: nome cliente a sinistra, a destra icona nota (se presente), lettera R (se operatore richiesto) e pallino del servizio. Nessun nome servizio.
// - Box da 30+ min: 2 righe: riga 1 nome cliente 14px grassetto maiuscolo bianco; riga 2 pallino 16px con anello bianco 2px + nome servizio 13px grassetto maiuscolo bianco. A destra in alto: solo icona nota (se note o online) e lettera R bianca (se operatore richiesto).
export function appointmentCardContent(a, { services = [], categories = [], compact15 = false } = {}) {
  const name = ([a.last_name, a.first_name].filter(Boolean).join(' ') || 'Cliente di passaggio').toUpperCase();
  const s = a.service_item || (a.services || [])[0] || null;
  const catalog = s ? services.find(item => item.id === s.service_id) : null;
  const category = catalog ? categories.find(item => item.id === catalog.category_id) : null;
  const color = s?.color || catalog?.color || DOT_COLORS[hash(category?.id ?? s?.service_id ?? s?.name ?? 0) % DOT_COLORS.length];

  const hasNotes = !!(a.source === 'online' || a.internal_notes || a.customer_notes || a.customer_profile_notes || a.customer_profile_preferences);
  const isRequested = !!(s?.requested_staff ?? a.requested_staff);

  const flags = [];
  if (a.is_new_customer) {
    flags.push(h('span', { class: 'appt-indicator new-customer-flag', title: 'Cliente nuova: primo appuntamento', 'aria-label': 'Cliente nuova' }, 'N'));
  }
  if (hasNotes) {
    const label = a.source === 'online' ? 'Prenotazione online · contiene fonte e codici' : 'Contiene note: apri l’appuntamento per leggerle';
    flags.push(h('span', { class: 'appt-indicator has-notes', title: label, 'aria-label': label }, icon('list')));
  }
  if (isRequested) {
    flags.push(h('span', { class: 'appt-indicator req-staff-flag', title: 'Operatore richiesto dal cliente', 'aria-label': 'Operatore richiesto' }, 'R'));
  }

  const dot = h('span', { class: 'appt-service-dot', style: { backgroundColor: color }, title: s?.name || '', 'aria-hidden': 'true' });

  if (compact15) {
    return [
      h('div', { class: 'appt-row-15' },
        h('b', { class: 'appt-customer', title: name, text: name }),
        h('div', { class: 'appt-right-15' }, ...flags, s ? dot : null))
    ];
  }

  const svcRow = s ? h('div', { class: 'appt-service', title: s.name },
    dot,
    h('span', { class: 'appt-service-name', text: String(s.name || '').toUpperCase() })) : null;

  return [
    h('div', { class: 'appt-card-top' },
      h('div', { class: 'appt-card-body' },
        h('b', { class: 'appt-customer', title: name, text: name }),
        svcRow ? h('div', { class: 'appt-services' }, svcRow) : null),
      flags.length ? h('div', { class: 'appt-indicators' }, flags) : null),
  ];
}
