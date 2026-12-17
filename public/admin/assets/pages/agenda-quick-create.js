import { h, icon, get, post, toast, toastErr, euro, fullName, toMin, minToT, weekday } from '../lib.js';
import { servicePrice, serviceAllowedForStaff } from './service-options.js';

const WD_SHORT = ['DOM', 'LUN', 'MAR', 'MER', 'GIO', 'VEN', 'SAB'];
function fmtDurHM(min) {
  const m = Math.max(5, Math.round(min || 0));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
function fmtPriceShort(cents) {
  const v = (cents || 0) / 100;
  return Number.isInteger(v) ? `${v}€` : `${v.toFixed(2).replace('.', ',')}€`;
}

// Pannello compatto accanto alla colonna cliccata (modello salone attuale, ~340px)
// + box provvisorio "NUOVO" nello slot cliccato.
export function openQuickCreate({ colEl, date, time, staffId, minS, ppm, staff, services, onSaved, onMoreOptions }) {
  // Chiudi eventuale pannello compatto già aperto
  document.querySelectorAll('.qc-popover,.appt-draft-new').forEach(el => el.remove());

  const st = {
    view: 'main', // 'main' | 'catalog'
    customer: null,
    createNew: false,
    newName: '',
    newPhone: '',
    query: '',
    results: [],
    rows: [], // { service_id, name, duration_min, processing_min, buffer_min, staff_id, requested_staff, note, noteOpen, time }
    saving: false,
    catalogQuery: '',
  };

  // Box provvisorio "NUOVO" nello slot cliccato
  const startMin = toMin(time);
  const draftEl = h('div', { class: 'appt source-staff appt-draft-new', 'aria-hidden': 'true' },
    h('div', { class: 'appt-row-15' }, h('b', { class: 'appt-customer', text: 'NUOVO' })));
  function syncDraft() {
    const totalWork = st.rows.length ? st.rows.reduce((n, r) => n + r.duration_min, 0) : 15;
    draftEl.style.top = `${Math.round((startMin - minS) * ppm) + 4}px`;
    draftEl.style.height = `${Math.max(20, Math.round(totalWork * ppm) - 8)}px`;
    draftEl.style.left = '4px';
    draftEl.style.width = 'calc(100% - 8px)';
  }
  syncDraft();
  colEl.appendChild(draftEl);

  const pop = h('div', { class: 'qc-popover', role: 'dialog', 'aria-label': 'Nuovo appuntamento' });
  document.body.appendChild(pop);

  function positionPopover() {
    const r = colEl.getBoundingClientRect();
    const dr = draftEl.getBoundingClientRect();
    const w = Math.min(340, window.innerWidth - 16);
    pop.style.width = `${w}px`;
    let left = r.right + 8;
    if (left + w > window.innerWidth - 8) left = r.left - w - 8;
    if (left < 8) left = Math.max(8, (window.innerWidth - w) / 2);
    const maxH = Math.min(580, window.innerHeight - 24);
    pop.style.maxHeight = `${maxH}px`;
    let top = Math.max(12, dr.top - 12);
    if (top + maxH > window.innerHeight - 12) top = Math.max(12, window.innerHeight - maxH - 12);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  let closed = false, searchTimer = null, searchSeq = 0;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(searchTimer);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onOutside, true);
    draftEl.remove();
    pop.remove();
  }
  const onKey = e => { if (e.key === 'Escape') close(); };
  const onOutside = e => {
    if (pop.contains(e.target) || draftEl.contains(e.target)) return;
    close();
  };
  document.addEventListener('keydown', onKey);
  setTimeout(() => document.addEventListener('pointerdown', onOutside, true), 0);

  function recalcTimes() {
    let cur = startMin;
    for (const r of st.rows) {
      r.time = minToT(cur);
      cur += r.duration_min + (r.processing_min || 0);
    }
    syncDraft();
  }

  function addService(svc) {
    const preferred = staffId && serviceAllowedForStaff(svc, staffId) ? staffId : (staff.find(s => serviceAllowedForStaff(svc, s.id))?.id || staffId || staff[0]?.id);
    const workMin = Math.max(5, (svc.duration_min || 30) - (svc.processing_min || 0));
    st.rows.push({
      service_id: svc.id,
      name: svc.name,
      duration_min: workMin,
      processing_min: svc.processing_min || 0,
      buffer_min: svc.buffer_min || 0,
      staff_id: preferred,
      requested_staff: false,
      note: '',
      noteOpen: false,
      time,
    });
    recalcTimes();
    st.view = 'main';
    render();
  }

  function canSave() {
    const hasCustomer = !!(st.customer || (st.createNew && st.newName.trim()));
    return hasCustomer && st.rows.length > 0 && !st.saving;
  }

  async function submit() {
    if (!canSave()) return;
    st.saving = true;
    render();
    try {
      recalcTimes();
      const notes = st.rows.map(r => r.note.trim()).filter(Boolean).join(' · ');
      const body = {
        date,
        time,
        staff_id: st.rows[0].staff_id || staffId,
        status: 'confermato',
        internal_notes: notes || undefined,
        requested_staff: st.rows.some(r => r.requested_staff),
        service_rows: st.rows.map(r => ({
          service_id: r.service_id,
          time: r.time,
          duration_min: r.duration_min + (r.processing_min || 0),
          staff_id: r.staff_id,
          buffer_min: r.buffer_min,
          requested_staff: r.requested_staff,
        })),
      };
      if (st.customer) {
        body.customer_id = st.customer.id;
      } else if (st.createNew) {
        const parts = st.newName.trim().split(/\s+/);
        body.customer = {
          last_name: parts.length > 1 ? parts[0] : '',
          first_name: parts.length > 1 ? parts.slice(1).join(' ') : parts[0],
          phone: st.newPhone.trim() || undefined,
        };
      }
      const r = await post('/api/admin/appointments', body);
      close();
      toast('Appuntamento creato', 'ok');
      if (r.email_warning) toast(r.email_warning, 'warn');
      await onSaved(date, r.appointment);
    } catch (e) {
      st.saving = false;
      toastErr(e);
      render();
    }
  }

  function customerSignals(c) {
    const todayMD = date.slice(5);
    const isBday = !!(c?.birth_date && String(c.birth_date).slice(5, 10) === todayMD);
    const isNew = !!(c?.created_at && (Date.now() - +new Date(c.created_at)) <= 30 * 86400000);
    const txt = `${c?.notes || ''} ${c?.preferences || ''}`.toLowerCase();
    const isFav = /preferit|vip|fedele/.test(txt);
    const isLate = /ritard/.test(txt);
    const isBlack = !!c?.is_blacklist;
    const mk = (on, cls, title, text) => h('span', { class: `qc-sig${on ? ' on ' + cls : ''}`, title }, text);
    return h('div', { class: 'qc-signals' },
      mk(isFav, 'sig-fav', 'Cliente preferito', '★'),
      mk(isBlack, 'sig-black', isBlack ? `In blacklist${c.blacklist_reason ? ': ' + c.blacklist_reason : ''}` : 'Blacklist', '⊘'),
      mk(isLate, 'sig-late', 'Ritardatario', '⏱'),
      mk(isBday, 'sig-bday', 'Compleanno', '🎂'),
      mk(isNew, 'sig-new', 'Nuovo cliente (ultimi 30 giorni)', 'N'));
  }

  function renderCatalog() {
    const q = st.catalogQuery.trim().toLowerCase();
    const list = services
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'it'))
      .filter(s => !q || s.name.toLowerCase().includes(q) || (s.short_name || '').toLowerCase().includes(q));
    const inp = h('input', {
      type: 'search',
      class: 'qc-input',
      placeholder: 'Cerca servizio',
      value: st.catalogQuery,
      oninput: e => { st.catalogQuery = e.target.value; renderCatalogList(); }
    });
    const listWrap = h('div', { class: 'qc-cat-list' });
    function renderCatalogList() {
      const qq = st.catalogQuery.trim().toLowerCase();
      const filtered = services
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, 'it'))
        .filter(s => !qq || s.name.toLowerCase().includes(qq) || (s.short_name || '').toLowerCase().includes(qq));
      listWrap.replaceChildren(...filtered.map(s => {
        const workMin = Math.max(5, (s.duration_min || 30) - (s.processing_min || 0));
        const price = servicePrice(s, staffId);
        return h('button', { type: 'button', class: 'qc-cat-item', onclick: () => addService(s) },
          h('span', { class: 'qc-cat-dot', style: { backgroundColor: s.color || '#4A93F9' } }),
          h('span', { class: 'qc-cat-name', text: s.name }),
          h('span', { class: 'qc-cat-meta', text: `${workMin}min / ${price === null ? '—' : fmtPriceShort(price)}` }));
      }));
    }
    renderCatalogList();
    pop.replaceChildren(
      h('div', { class: 'qc-head' },
        h('button', { type: 'button', class: 'qc-icon-btn', 'aria-label': 'Indietro', onclick: () => { st.view = 'main'; render(); } }, icon('chevL')),
        h('span', { class: 'qc-title', text: 'Aggiungi servizio' }),
        h('span', { style: { width: '32px' } })),
      h('div', { class: 'qc-body' }, inp, listWrap));
    setTimeout(() => inp.focus(), 0);
  }

  function render() {
    if (st.view === 'catalog') { renderCatalog(); positionPopover(); return; }
    recalcTimes();
    const dayLabel = `${WD_SHORT[weekday(date)]} ${+date.slice(8)} - ${time}`;
    const okBtn = h('button', {
      type: 'button',
      class: 'qc-ok-btn',
      disabled: !canSave(),
      'aria-label': 'Salva appuntamento',
      title: canSave() ? 'Salva appuntamento' : 'Seleziona cliente e almeno un servizio',
      onclick: submit,
    }, '✓');

    // Blocco cliente
    const custWrap = h('div', { class: 'qc-section' });
    if (st.customer) {
      custWrap.append(
        h('div', { class: 'qc-cust-picked' },
          h('div', { class: 'qc-cust-picked-info' },
            h('strong', { text: fullName(st.customer) }),
            st.customer.phone ? h('span', { class: 'qc-muted', text: st.customer.phone }) : null),
          h('button', { type: 'button', class: 'qc-icon-btn', title: 'Cambia cliente', onclick: () => { st.customer = null; st.query = ''; st.results = []; render(); } }, '✕')),
        customerSignals(st.customer));
    } else if (st.createNew) {
      const nameInp = h('input', { type: 'text', class: 'qc-input', placeholder: 'Cognome e Nome', value: st.newName, oninput: e => { st.newName = e.target.value; okBtn.disabled = !canSave(); } });
      const phoneInp = h('input', { type: 'tel', class: 'qc-input', placeholder: 'Telefono', value: st.newPhone, oninput: e => { st.newPhone = e.target.value; } });
      custWrap.append(
        h('div', { class: 'qc-new-cust' },
          h('div', { class: 'qc-new-cust-head' },
            h('span', { text: 'Nuovo cliente' }),
            h('button', { type: 'button', class: 'qc-link', onclick: () => { st.createNew = false; render(); } }, 'Cerca esistente')),
          nameInp, phoneInp));
    } else {
      const resBox = h('div', { class: 'qc-results' });
      function drawResults() {
        resBox.replaceChildren();
        if (!st.query.trim()) return;
        for (const c of st.results.slice(0, 6)) {
          resBox.appendChild(h('button', { type: 'button', class: 'qc-res-item', onclick: () => { st.customer = c; st.results = []; render(); } },
            h('span', { text: fullName(c) }),
            h('span', { class: 'qc-muted', text: c.phone || '' })));
        }
        if (!st.results.length && st.query.trim().length >= 2) {
          resBox.appendChild(h('button', { type: 'button', class: 'qc-res-item qc-res-create', onclick: () => { st.createNew = true; st.newName = st.query.trim(); render(); } },
            h('span', { text: `+ Crea cliente "${st.query.trim()}"` })));
        }
      }
      const searchInp = h('input', {
        type: 'search',
        class: 'qc-input',
        placeholder: 'Cognome e Nome',
        value: st.query,
        oninput: e => {
          st.query = e.target.value;
          clearTimeout(searchTimer);
          const q = st.query.trim();
          if (q.length < 2) { st.results = []; drawResults(); return; }
          const seq = ++searchSeq;
          searchTimer = setTimeout(async () => {
            try {
              const r = await get(`/api/admin/customers?q=${encodeURIComponent(q)}&limit=8`);
              if (seq !== searchSeq || closed) return;
              st.results = r.rows || r.items || [];
              drawResults();
            } catch { /* ignore */ }
          }, 180);
        }
      });
      drawResults();
      custWrap.append(searchInp, resBox, customerSignals(null));
    }

    // Righe servizi aggiunti
    const rowsWrap = h('div', { class: 'qc-rows' });
    st.rows.forEach((r, idx) => {
      const svc = services.find(x => x.id === r.service_id);
      const endMin = toMin(r.time) + r.duration_min + (r.processing_min || 0);
      if (idx === 0) rowsWrap.appendChild(h('div', { class: 'qc-time-sep', text: r.time }));
      const staffSelect = h('select', { class: 'qc-select', onchange: e => { r.staff_id = +e.target.value; render(); } },
        staff.filter(s => !svc || serviceAllowedForStaff(svc, s.id)).map(s => h('option', { value: s.id, selected: s.id === r.staff_id, text: s.name })));
      const bufSelect = h('select', { class: 'qc-select qc-buf-sel', 'aria-label': 'Tempo di pulizia', onchange: e => { r.buffer_min = +e.target.value; } },
        [0, 5, 10, 15, 20, 30].map(m => h('option', { value: m, selected: (r.buffer_min || 0) === m, text: m === 0 ? '0 min' : `${m} min` })));
      rowsWrap.appendChild(h('div', { class: 'qc-svc-row' },
        h('div', { class: 'qc-svc-top' },
          h('strong', { class: 'qc-svc-name', text: r.name }),
          h('div', { class: 'qc-stepper' },
            h('button', { type: 'button', onclick: () => { r.duration_min = Math.max(5, r.duration_min - 5); render(); } }, '−'),
            h('span', { text: fmtDurHM(r.duration_min) }),
            h('button', { type: 'button', onclick: () => { r.duration_min = Math.min(360, r.duration_min + 5); render(); } }, '+')),
          h('button', { type: 'button', class: 'qc-icon-btn qc-del', title: 'Rimuovi servizio', onclick: () => { st.rows.splice(idx, 1); render(); } }, '🗑')),
        h('div', { class: 'qc-svc-mid' },
          h('span', { class: 'qc-con-lbl', text: 'CON' }),
          staffSelect,
          h('button', {
            type: 'button',
            class: `qc-r-btn${r.requested_staff ? ' on' : ''}`,
            title: 'Operatore richiesto (R)',
            onclick: () => { r.requested_staff = !r.requested_staff; render(); }
          }, 'R'),
          h('button', {
            type: 'button',
            class: `qc-icon-btn${r.note || r.noteOpen ? ' on' : ''}`,
            title: 'Nota',
            onclick: () => { r.noteOpen = !r.noteOpen; render(); }
          }, icon('list'))),
        r.noteOpen ? h('input', { type: 'text', class: 'qc-input qc-note-inp', placeholder: 'Nota interna…', value: r.note, oninput: e => { r.note = e.target.value; } }) : null,
        h('div', { class: 'qc-svc-buf' },
          h('span', { class: 'qc-muted', text: 'Tempo di pulizia' }),
          bufSelect)));

      // Correlati obbligatori suggeriti con un tocco
      const mandatoryIds = svc?.mandatory_service_ids || [];
      for (const reqId of mandatoryIds) {
        if (st.rows.some(x => x.service_id === reqId)) continue;
        const reqSvc = services.find(x => x.id === reqId);
        if (!reqSvc) continue;
        rowsWrap.appendChild(h('button', { type: 'button', class: 'qc-suggest-btn', onclick: () => addService(reqSvc) },
          `+ Aggiungi correlato: ${reqSvc.name}`));
      }

      rowsWrap.appendChild(h('div', { class: 'qc-time-sep', text: `${minToT(endMin)}${r.processing_min ? ` (incl. ${r.processing_min} min posa)` : ''}` }));
    });

    // Più usati (quick_pick)
    const quickPicks = services.filter(s => s.quick_pick);
    const quickRow = quickPicks.length ? h('div', { class: 'qc-quick' },
      h('span', { class: 'qc-quick-lbl', text: 'Più usati' }),
      h('div', { class: 'qc-quick-tags' }, quickPicks.map(s =>
        h('button', {
          type: 'button',
          class: 'qc-quick-tag',
          style: { color: s.color || '#4A93F9' },
          title: s.name,
          onclick: () => addService(s)
        }, (s.short_name || s.name.slice(0, 3)).toUpperCase())))) : null;

    pop.replaceChildren(
      h('div', { class: 'qc-head' },
        h('button', { type: 'button', class: 'qc-icon-btn', 'aria-label': 'Chiudi', onclick: close }, '✕'),
        h('span', { class: 'qc-title', text: dayLabel }),
        okBtn),
      h('div', { class: 'qc-body' },
        custWrap,
        rowsWrap,
        h('button', { type: 'button', class: 'qc-add-svc-btn', onclick: () => { st.view = 'catalog'; st.catalogQuery = ''; render(); } }, '+ AGGIUNGI SERVIZIO'),
        quickRow),
      h('div', { class: 'qc-foot' },
        h('button', {
          type: 'button',
          class: 'qc-link',
          onclick: () => {
            const pre = { date, time, staff_id: st.rows[0]?.staff_id || staffId };
            close();
            onMoreOptions(pre);
          }
        }, 'Più opzioni')));
    positionPopover();
  }

  render();
  return { close };
}
