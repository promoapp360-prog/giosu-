import { h, icon, get, post, put, del, euro, dur, table, tabs, card, modal, formModal, button, toast, toastErr, invalidate, AUD, loading } from '../lib.js';
import { operatorPrices, servicePriceLabel } from './service-options.js';

const GENDER = { donna: 'Donna', uomo: 'Uomo', unisex: 'Unisex' };
const PALETTE = [
  '#e17055', '#fdcb6e', '#e84393', '#d63031', '#00b894', '#a29bfe', '#6c5ce7', '#f39c12',
  '#be2edd', '#0984e3', '#74b9ff', '#00cec9', '#6ab04c', '#ff9ff3', '#54a0ff', '#10ac84',
];

export default async function ({ content, actions }) {
  let tab = 'servizi';
  const body = h('div');
  const addBtn = h('button', { class: 'btn primary', onclick: () => (tab === 'servizi' ? editService() : editCategory()) }, icon('plus'), 'Nuovo');
  actions.append(addBtn);
  content.append(body);
  let cats = [], svcs = [], staffList = [];

  async function load() {
    body.innerHTML = ''; body.appendChild(loading());
    try {
      [cats, svcs, staffList] = await Promise.all([
        get('/api/admin/r/categories'),
        get('/api/admin/r/services'),
        get('/api/admin/staff'),
      ]);
    } catch (e) { return toastErr(e); }
    invalidate('services');
    render();
  }

  function workMin(s) {
    return s.processing_min > 0 ? (s.processing_start_min || Math.max(5, s.duration_min - s.processing_min)) : s.duration_min;
  }

  function render() {
    body.innerHTML = '';
    body.append(tabs([['servizi', 'Servizi e prezzi'], ['categorie', 'Categorie']], tab, k => { tab = k; render(); }));
    if (tab === 'categorie') {
      body.append(card(null, table([
        { label: 'Categoria', key: 'name' },
        { label: 'Gruppo', render: c => AUD[c.audience] || c.audience },
        { label: 'Ordine', key: 'sort', class: 'right' },
        { label: 'Servizi', render: c => svcs.filter(s => s.category_id === c.id).length, class: 'right' },
      ], cats, { onRow: editCategory })));
      return;
    }
    body.append(h('div', { class: 'alert', style: { marginBottom: '14px' } },
      'Durata = tempo di lavoro dell’operatore. ', h('strong', { text: 'Posa' }),
      ' = tempo aggiuntivo in cui la cliente attende e l’operatore resta libero. Durata totale occupata in agenda = durata + posa (+ eventuale sanificazione).'));

    const byCat = new Map();
    for (const s of svcs) {
      const cName = cats.find(c => c.id === s.category_id)?.name || 'Altri servizi';
      if (!byCat.has(cName)) byCat.set(cName, []);
      byCat.get(cName).push(s);
    }
    const sortedCats = [...byCat.keys()].sort((a, b) => a.localeCompare(b, 'it'));
    for (const cName of sortedCats) {
      const list = byCat.get(cName);
      body.append(h('div', { style: { marginBottom: '16px' } }, card(cName, table([
        {
          label: 'Servizio',
          render: s => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
            h('span', { class: 'dot', style: { background: s.color || '#74b9ff', width: '12px', height: '12px', flexShrink: 0 } }),
            h('div', null,
              h('div', { class: 'row', style: { gap: '6px', alignItems: 'center' } },
                h('strong', { text: s.name }),
                s.short_name ? h('span', { class: 'badge', text: s.short_name }) : null,
                s.quick_pick ? h('span', { class: 'badge info', text: 'Scelta veloce' }) : null,
                s.package_only ? h('span', { class: 'badge warn', text: 'Solo pacchetto' }) : null),
              h('div', { class: 'small muted', text: `${GENDER[s.gender] || AUD[s.audience] || ''}${s.mandatory_service_ids?.length ? ' · Correlato: ' + s.mandatory_service_ids.map(id => svcs.find(x => x.id === id)?.name || '').filter(Boolean).join(', ') : ''}` }))),
        },
        { label: 'Prezzo', render: s => s.operator_pricing_only ? servicePriceLabel(s, null) : (s.price_from ? 'da ' : '') + euro(s.price_cents), class: 'right mono' },
        { label: 'Durata', render: s => dur(workMin(s)) },
        { label: 'Posa', render: s => s.processing_min ? `+${dur(s.processing_min)}` : '—' },
        { label: 'Pulizia', render: s => s.buffer_min ? `${s.buffer_min} min` : '—' },
        {
          label: 'Operatori',
          render: s => {
            if (!s.staff_restricted) return h('span', { class: 'small muted', text: 'Tutti' });
            const listSt = s.staff_assignments || [];
            if (!listSt.length) return h('span', { class: 'badge warn', text: 'Nessuno' });
            return h('span', { class: 'small', text: listSt.map(a => {
              const name = staffList.find(st => st.id === a.staff_id)?.name || `#${a.staff_id}`;
              return a.online_bookable ? name : `${name} (no web)`;
            }).join(', ') });
          },
        },
        { label: 'Web', render: s => h('span', { class: `badge ${s.online_bookable && !s.package_only ? 'ok' : ''}`, text: s.online_bookable && !s.package_only ? 'Sì' : 'No' }) },
        { label: 'Prezzi op.', render: s => h('button', { class: 'btn sm', type: 'button', onclick: ev => { ev.stopPropagation(); operatorPrices(s, load).catch(toastErr); } }, 'Prezzi') },
      ], list, { onRow: editService }))));
    }
    if (!svcs.length) body.append(h('div', { class: 'card empty', text: 'Nessun servizio: crea il primo con “Nuovo”.' }));
  }

  function editService(s) {
    const isNew = !s;
    const defaultColor = s?.color || PALETTE[svcs.length % PALETTE.length];
    const workInit = s ? workMin(s) : 30;
    const poseInit = s ? (s.processing_min || 0) : 0;
    const bufInit = s ? (s.buffer_min || 0) : 0;
    const state = {
      name: s?.name || '',
      short_name: s?.short_name || '',
      color: defaultColor,
      category_id: s?.category_id || (cats[0]?.id ?? ''),
      gender: s?.gender || (s?.audience === 'uomo' ? 'uomo' : 'donna'),
      audience: s?.audience || 'donna',
      price_euros: s ? (s.price_cents / 100).toFixed(2).replace('.', ',') : '0,00',
      work_duration_min: workInit,
      processing_min: poseInit,
      has_buffer: bufInit > 0,
      buffer_min: bufInit || 10,
      has_variants: !!s?.has_variants,
      variants: Array.isArray(s?.variants) ? s.variants.map(v => ({
        name: v.name || '',
        price_euros: ((v.price_cents || 0) / 100).toFixed(2).replace('.', ','),
        duration_min: v.duration_min || 30,
        processing_min: v.processing_min || 0,
      })) : [],
      mandatory_service_ids: new Set(s?.mandatory_service_ids || []),
      staff_map: new Map(staffList.map(st => {
        const ex = s?.staff_assignments?.find(a => a.staff_id === st.id);
        const enabled = s ? (s.staff_restricted ? !!ex : true) : true;
        const online = ex ? !!ex.online_bookable : true;
        return [st.id, { enabled, online_bookable: online }];
      })),
      online_bookable: s ? !!s.online_bookable : true,
      package_only: !!s?.package_only,
      quick_pick: !!s?.quick_pick,
      active: s ? !!s.active : true,
      description: s?.description || '',
    };

    const nameI = h('input', { type: 'text', value: state.name, required: true, maxlength: 120 });
    const shortI = h('input', { type: 'text', value: state.short_name, maxlength: 4, placeholder: 'Es. COL', style: { textTransform: 'uppercase' } });
    const colorI = h('input', { type: 'color', value: state.color, style: { width: '56px', height: '42px', padding: '2px', cursor: 'pointer' } });
    const catI = h('select', {}, h('option', { value: '' }, '— Nessuna —'),
      cats.map(c => h('option', { value: c.id, selected: String(c.id) === String(state.category_id), text: c.name })));
    const genderI = h('select', {}, Object.entries(GENDER).map(([k, l]) => h('option', { value: k, selected: state.gender === k, text: l })));
    const priceI = h('input', { type: 'text', inputmode: 'decimal', value: state.price_euros, required: true });
    const workI = h('input', { type: 'number', min: 5, max: 600, step: 5, value: state.work_duration_min, required: true });
    const poseI = h('input', { type: 'number', min: 0, max: 600, step: 5, value: state.processing_min });
    const hasBufI = h('input', { type: 'checkbox', checked: state.has_buffer });
    const bufI = h('input', { type: 'number', min: 0, max: 180, step: 5, value: state.buffer_min });
    const totalBox = h('div', { class: 'alert small' });
    const updateTotal = () => {
      const w = +workI.value || 0, p = +poseI.value || 0, b = hasBufI.checked ? (+bufI.value || 0) : 0;
      bufI.closest('label').style.display = hasBufI.checked ? '' : 'none';
      totalBox.textContent = `Durata totale occupata in agenda: ${dur(w + p + b)} (lavoro ${dur(w)}${p ? ` + posa ${dur(p)}` : ''}${b ? ` + sanificazione ${dur(b)}` : ''})`;
    };
    workI.addEventListener('input', updateTotal);
    poseI.addEventListener('input', updateTotal);
    hasBufI.addEventListener('change', updateTotal);
    bufI.addEventListener('input', updateTotal);

    // Correlati obbligatori
    const mandBox = h('div', { class: 'stack', style: { maxHeight: '160px', overflowY: 'auto', padding: '8px', border: '1px solid var(--border)', borderRadius: '8px' } });
    for (const other of svcs.filter(x => x.id !== s?.id).sort((a, b) => a.name.localeCompare(b.name, 'it'))) {
      const cb = h('input', { type: 'checkbox', checked: state.mandatory_service_ids.has(other.id), onchange: e => {
        if (e.target.checked) state.mandatory_service_ids.add(other.id); else state.mandatory_service_ids.delete(other.id);
      } });
      mandBox.append(h('label', { class: 'check' }, cb, `${other.name} (${dur(workMin(other))}${other.processing_min ? ` + ${other.processing_min}' posa` : ''})`));
    }
    if (!mandBox.children.length) mandBox.append(h('span', { class: 'small muted', text: 'Salva prima almeno un altro servizio per abbinarlo.' }));

    // Varianti di prezzo/durata
    const hasVarI = h('input', { type: 'checkbox', checked: state.has_variants });
    const varList = h('div', { class: 'stack' });
    const varWrap = h('div', { class: 'stack' }, varList, button('+ Aggiungi variante', () => {
      state.variants.push({ name: '', price_euros: '0,00', duration_min: 30, processing_min: 0 });
      drawVariants();
    }, 'btn sm'));
    function drawVariants() {
      varWrap.style.display = hasVarI.checked ? '' : 'none';
      varList.replaceChildren(...state.variants.map((v, idx) => {
        const vn = h('input', { type: 'text', placeholder: 'Nome variante (es. Capelli lunghi)', value: v.name, oninput: e => { v.name = e.target.value; } });
        const vp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '€', value: v.price_euros, style: { width: '90px' }, oninput: e => { v.price_euros = e.target.value; } });
        const vd = h('input', { type: 'number', min: 5, max: 600, step: 5, value: v.duration_min, style: { width: '80px' }, oninput: e => { v.duration_min = +e.target.value || 0; } });
        const vpo = h('input', { type: 'number', min: 0, max: 600, step: 5, value: v.processing_min, style: { width: '80px' }, oninput: e => { v.processing_min = +e.target.value || 0; } });
        return h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
          vn, vp, h('span', { class: 'small muted', text: 'min' }), vd, h('span', { class: 'small muted', text: 'posa' }), vpo,
          button('×', () => { state.variants.splice(idx, 1); drawVariants(); }, 'btn sm danger'));
      }));
    }
    hasVarI.addEventListener('change', drawVariants);

    // Operatori abilitati + disponibile online
    const staffTable = h('div', { class: 'stack', style: { gap: '6px' } });
    for (const st of staffList) {
      const entry = state.staff_map.get(st.id);
      const enCb = h('input', { type: 'checkbox', checked: entry.enabled });
      const onCb = h('input', { type: 'checkbox', checked: entry.online_bookable, disabled: !entry.enabled });
      enCb.addEventListener('change', () => {
        entry.enabled = enCb.checked;
        onCb.disabled = !enCb.checked;
        if (!enCb.checked) { entry.online_bookable = false; onCb.checked = false; }
      });
      onCb.addEventListener('change', () => { entry.online_bookable = onCb.checked; });
      staffTable.append(h('div', { class: 'row between', style: { padding: '6px 10px', border: '1px solid var(--border)', borderRadius: '8px' } },
        h('label', { class: 'check' }, enCb, h('strong', { text: st.name })),
        h('label', { class: 'check small' }, onCb, 'Disponibile online')));
    }

    const onlineI = h('input', { type: 'checkbox', checked: state.online_bookable });
    const pkgI = h('input', { type: 'checkbox', checked: state.package_only });
    const quickI = h('input', { type: 'checkbox', checked: state.quick_pick });
    const activeI = h('input', { type: 'checkbox', checked: state.active });
    const descI = h('textarea', { rows: 3, value: state.description }); descI.value = state.description;

    const field = (label, el) => h('label', { class: 'field' }, h('span', { text: label }), el);
    const bodyEl = h('div', { class: 'stack' },
      h('div', { class: 'form-grid' },
        field('Nome servizio *', nameI),
        field('Nome abbreviato (2–4 lettere)', shortI),
        field('Colore del servizio', colorI),
        field('Categoria', catI),
        field('Genere', genderI),
        field('Prezzo (€) *', priceI),
        field('Durata lavoro operatore (min) *', workI),
        field('Tempo di posa aggiuntivo (min, 0 = nessuna)', poseI),
      ),
      totalBox,
      h('div', { class: 'row', style: { gap: '16px', flexWrap: 'wrap', alignItems: 'center' } },
        h('label', { class: 'check' }, hasBufI, 'Tempo di sanificazione/pulizia dopo il servizio'),
        field('Minuti sanificazione', bufI)),
      h('div', { class: 'stack' }, h('strong', { text: 'Trattamento obbligatorio correlato' }),
        h('span', { class: 'small muted', text: 'Servizi aggiunti automaticamente subito dopo quando si prenota questo trattamento.' }), mandBox),
      h('div', { class: 'stack' },
        h('label', { class: 'check' }, hasVarI, 'Varianti di prezzo/durata'),
        varWrap),
      h('div', { class: 'stack' }, h('strong', { text: 'Operatori abilitati' }), staffTable),
      h('div', { class: 'row', style: { gap: '16px', flexWrap: 'wrap' } },
        h('label', { class: 'check' }, onlineI, 'Prenotabile da web'),
        h('label', { class: 'check' }, pkgI, 'Prenotabile solo in pacchetto'),
        h('label', { class: 'check' }, quickI, 'Aggiungi a scelta veloce'),
        h('label', { class: 'check' }, activeI, 'Attivo')),
      field('Descrizione', descI),
    );

    updateTotal();
    drawVariants();

    const saveBtn = button(isNew ? 'Crea servizio' : 'Salva modifiche', async () => {
      const payload = {
        name: nameI.value.trim(),
        short_name: shortI.value.trim().toUpperCase() || null,
        color: colorI.value,
        category_id: catI.value ? +catI.value : null,
        gender: genderI.value,
        audience: s?.audience || (genderI.value === 'uomo' ? 'uomo' : 'donna'),
        price_cents: priceI.value,
        work_duration_min: +workI.value,
        processing_min: +poseI.value || 0,
        has_buffer: hasBufI.checked,
        buffer_min: hasBufI.checked ? (+bufI.value || 0) : 0,
        has_variants: hasVarI.checked,
        variants: hasVarI.checked ? state.variants.map(v => ({
          name: v.name.trim(),
          price_euros: v.price_euros,
          duration_min: +v.duration_min,
          processing_min: +v.processing_min || 0,
        })) : [],
        mandatory_service_ids: [...state.mandatory_service_ids],
        staff_assignments: [...state.staff_map.entries()].map(([staff_id, v]) => ({
          staff_id, enabled: v.enabled, online_bookable: v.enabled && v.online_bookable,
        })),
        online_bookable: onlineI.checked,
        package_only: pkgI.checked,
        quick_pick: quickI.checked,
        active: activeI.checked,
        description: descI.value.trim() || null,
      };
      if (isNew) await post('/api/admin/r/services', payload);
      else await put(`/api/admin/r/services/${s.id}`, payload);
      await dlg.close();
      toast(isNew ? 'Servizio creato' : 'Servizio aggiornato', 'ok');
      await load();
    }, 'btn primary');

    const footer = [saveBtn];
    if (!isNew) {
      footer.unshift(button('Elimina', async () => {
        await del(`/api/admin/r/services/${s.id}`);
        await dlg.close();
        toast('Servizio eliminato', 'ok');
        await load();
      }, 'btn danger'));
    }
    const dlg = modal({ title: isNew ? 'Nuovo servizio' : `Modifica servizio · ${s.name}`, size: 'wide', body: bodyEl, footer });
  }

  function editCategory(c) {
    formModal({
      title: c ? 'Modifica categoria' : 'Nuova categoria', size: 'narrow', values: c || { audience: 'donna' },
      fields: [
        { name: 'name', label: 'Nome', required: true, full: true },
        { name: 'audience', label: 'Gruppo', type: 'select', options: Object.entries(AUD), empty: false },
        { name: 'sort', label: 'Ordine', type: 'number' },
      ],
      onSave: async v => { if (c) await put(`/api/admin/r/categories/${c.id}`, v); else await post('/api/admin/r/categories', v); load(); },
      deleteFn: c ? async () => { await del(`/api/admin/r/categories/${c.id}`); load(); } : null,
    });
  }

  load();
}
