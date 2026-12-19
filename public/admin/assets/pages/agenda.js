import { h, icon, get, post, patch, can, state, euro, today, addDays, weekday, toMin, minToT, localParts, fmtTime, longDate, fullName, statusBadge, STATUS, modal, form, toast, toastErr, confirmDialog, busy, button, cached, invalidate, dur, AUD, pref, loading, searchBox, fmtDateTime } from '../lib.js';
import {appointmentPanel} from './appointment-panel.js';
import {whatsappReminderBadge} from './whatsapp-reminder.js';
import {createPlacement} from './appointment-placement.js';
import {appointmentCreate} from './appointment-create.js';
import {processingGaps} from './processing-gaps.js';
import {miniCalendar,appointmentHover,blockDialog,multiBlocks,viewBlock,staffBlockMenu} from './agenda-tools.js';
import {addWaitlistDialog} from './waitlist.js';
import {dateCarousel} from './agenda-date-carousel.js';
import {appointmentCardContent} from './agenda-card.js';
import {openQuickCreate} from './agenda-quick-create.js';

const PPM = 37 / 15; // 15 minuti = 37 px (1 ora = 148 px), come nell'agenda del salone attuale
const WD = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];

export default async function ({ content, actions, params }) {
  const S = { view: pref('agenda_view') || 'day',step:[5,10,15,20,30,60].includes(+pref('agenda_step'))?+pref('agenda_step'):15, date: params[0] && /^\d{4}-\d{2}-\d{2}$/.test(params[0]) ? params[0] : today(), staffFilter: pref('agenda_staff') || '', locFilter: pref('agenda_location') || '', data: null };
  const services = await cached('services', '/api/admin/r/services?active=1');
  const categories = await cached('categories', '/api/admin/r/categories');
  const locations = await cached('locations', '/api/admin/r/locations').catch(() => []);
  const locName = l => String(l?.name || '').split(/\s+[–-]\s+/).pop();
  const editable = can('agenda.edit')||can('agenda.own');
  if(state.me.role==='base'||state.me.role==='operator')S.staffFilter='';

  const dateI = h('input', { type: 'date', value: S.date, style: { width: 'auto' }, onchange: () => { S.date = dateI.value; load(); } });
  const viewSeg = h('div', { class: 'seg agenda-view-seg' }, [['day', 'Giornaliera'], ['week', 'Settimanale'], ['month', 'Mensile']].map(([k, l]) => h('button', { 'data-v': k, onclick: () => { S.view = k; pref('agenda_view', k); load(); } }, l)));
  const staffSel = h('select', { class: 'agenda-staff-sel', 'aria-label': 'Operatore visualizzato', style: { width: 'auto' }, onchange: () => { S.staffFilter = staffSel.value; pref('agenda_staff', S.staffFilter); render(); } });
  // Due pulsanti, uno per sede: un clic mostra solo quel salone, un secondo clic sullo stesso torna a tutti e due.
  const locSel = h('div', { class: 'seg agenda-view-seg agenda-loc-seg', role: 'group', 'aria-label': 'Salone visualizzato' });
  const goToday=button('Vai a oggi',()=>{S.renderKey=null;S.date=today();load();},'btn ghost');
  const clockEl = h('span', { class: 'agenda-clock', 'aria-label': 'Ora attuale' });
  const updateClock = () => { clockEl.textContent = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: state.tenant?.timezone || 'Europe/Rome' }).format(new Date()); };
  updateClock();
  const clockTimer = setInterval(updateClock, 30000);
  const label = h('strong', { class: 'agenda-date-label', style: { fontSize: '1.05rem', minWidth: '150px' } });
  const pendingBtn = h('button', { class: 'btn', onclick: showPending });
  const waitlistBtn = h('button', { class: 'btn agenda-waitlist-btn', type: 'button', title: 'Lista d’attesa', onclick: () => { if (S.waiting?.length) location.hash = '#/attesa'; else addWaitlistDialog({ date: S.date, onSaved: load }); } });
  const legendTip = h('span', { class: 'agenda-legend-inline', title: 'Rosso: prenotazione online · Blu: inserita dal salone · Verde: concluso / pagato · Grigio: giorno passato', 'aria-label': 'Legenda colori agenda: rosso online, blu salone, verde concluso o pagato, grigio giorno passato' },
    h('span', { class: 'dot origin-online' }),
    h('span', { class: 'dot origin-staff' }),
    h('span', { class: 'dot origin-paid' }),
    h('span', { class: 'dot origin-past' }),
    h('span', { class: 'agenda-legend-q', text: '?' }));
  const dates=dateCarousel({onSelect:day=>{S.date=day;S.view='day';pref('agenda_view','day');load();}});
  const toolbar = h('div', { class: 'agenda-toolbar' },
    h('button', { class: 'btn icon', 'aria-label': 'Precedente', onclick: () => shift(-1) }, icon('chevL')), h('button', { class: 'btn', onclick: () => { S.renderKey=null;S.date = today(); load(); } }, 'Oggi'),
    h('button', { class: 'btn icon', 'aria-label': 'Successivo', onclick: () => shift(1) }, icon('chevR')), label, clockEl, goToday, h('div', { class: 'spacer' }), dateI, locSel, staffSel, viewSeg, pendingBtn,
    can('waitlist.manage') && state.tenant.modules.waitlist !== false ? waitlistBtn : null,
    legendTip,
    button('Aggiorna',load,'btn'));
  if (editable) actions.append(h('button', { class: 'btn primary', onclick: addMenu }, icon('plus'), 'Aggiungi'));
  if (can('marketing.manage') && state.tenant.modules.marketing !== false) actions.append(h('a', { class: 'btn', href: '#/marketing', title: 'Promo dell’ultimo minuto (Flash Promo)' }, '⚡ Flash Promo'));
  if(state.me.role!=='base')actions.append(h('button', { class: 'btn', onclick: searchDialog }, icon('search'), 'Cerca'));
  const cal = h('div');
  const placementMount=h('div');
  const blocksMount=h('div'),mini=h('aside',{class:'agenda-mini'}),main=h('div',{class:'agenda-main'},placementMount,blocksMount,cal);
  const placement=createPlacement({mount:placementMount,getGeometry:()=>S.geom,getStaff:()=>S.data?.staff||[],ppm:PPM,onSaved:async date=>{S.date=date;await load();}});
  const blocks=multiBlocks({mount:blocksMount,getGeometry:()=>S.geom,ppm:PPM,onSaved:load});
  const hoverCleanup=[];
  let detailPanel, quickCreatePanel;
  content.append(toolbar,dates.root,h('div',{class:'agenda-layout'},mini,main));
  function addMenu(){
    const m=modal({title:'Aggiungi',size:'narrow',body:h('div',{class:'stack'},
      button('Appuntamento',async()=>{await m.close();await newAppointment({});}),
      button('Blocco',async()=>{await m.close();newBlock();}),
      button('Blocchi multipli',async()=>{await m.close();startBlocks();}),
      can('waitlist.manage')&&state.tenant.modules.waitlist!==false?button('Lista d’attesa',async()=>{await m.close();await addWaitlistDialog({date:S.date,onSaved:load});}):null)});
  }
  function newBlock(){blockDialog({date:S.date,staff:S.data?.staff||[],staffId:+S.staffFilter||null,onSaved:load});}
  async function startBlocks(){if(!S.data)return;if(S.view==='month'){S.view='week';await load();}if(S.view==='week'&&!S.staffFilter)S.staffFilter=String(S.data.staff[0]?.id||'');placement.stop();blocks.start();render();}

  function shift(n) {
    if (S.view === 'day') S.date = addDays(S.date, n);
    else if (S.view === 'week') S.date = addDays(S.date, 7 * n);
    else { const [y, m] = S.date.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); S.date = d.toISOString().slice(0, 10); }
    load();
  }
  function range() {
    if (S.view === 'day') return [S.date, S.date];
    if (S.view === 'week') { const mon = addDays(S.date, -((weekday(S.date) + 6) % 7)); return [mon, addDays(mon, 6)]; }
    const first = S.date.slice(0, 8) + '01'; const start = addDays(first, -((weekday(first) + 6) % 7));
    return [start, addDays(start, 41)];
  }

  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    dateI.value = S.date;
    [...viewSeg.children].forEach(b => b.classList.toggle('on', b.dataset.v === S.view));
    const [from, to] = range();
    if (!S.data) { cal.innerHTML = ''; cal.appendChild(loading()); }
    try {
      const [d,waiting] = await Promise.all([get(`/api/admin/agenda?from=${from}&to=${to}`),
        can('waitlist.manage')&&state.tenant.modules.waitlist!==false?get('/api/admin/waitlist?status=attesa'):Promise.resolve([])]);
      if (seq !== loadSeq) return;
      S.data = d; S.from = from; S.to = to;S.waiting=waiting;
      render();
    } catch (e) { toastErr(e); }
  }

  // Filtro salone: un operatore appartiene alla sede indicata nella sua scheda (staff.location_id); senza sede lavora in tutte e due.
  function salonsInUse() { const ids = new Set((S.data?.staff || []).map(s => s.location_id).filter(Boolean)); return (Array.isArray(locations) ? locations : []).filter(l => ids.has(l.id)); }
  function staffInSalon(st) { return !S.locFilter || !st?.location_id || String(st.location_id) === S.locFilter; }
  function visibleStaff() { return (S.data?.staff || []).filter(staffInSalon); }
  function staffIdInSalon(id) { if (!S.locFilter) return true; const st = (S.data?.staff || []).find(s => s.id === id); return staffInSalon(st); }
  // La sede scritta sull'appuntamento vale più di quella dell'operatore (Giosuè lavora in tutte e due).
  function apptInSalon(a) { if (!S.locFilter) return true; if (a.location_id) return String(a.location_id) === S.locFilter; return staffIdInSalon(a.staff_id) || (a.services || []).some(r => staffIdInSalon(r.staff_id)); }

  function render() {
    const d = S.data; if (!d) return;
    const salons = salonsInUse();
    if (S.locFilter && !salons.some(l => String(l.id) === S.locFilter)) S.locFilter = '';
    locSel.hidden = salons.length < 2;
    locSel.replaceChildren(...salons.map(l => {
      const on = String(l.id) === S.locFilter;
      return h('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), title: on ? 'Mostra tutti e due i saloni' : `Mostra solo ${locName(l)}`,
        onclick: () => { S.locFilter = on ? '' : String(l.id); pref('agenda_location', S.locFilter); render(); } }, locName(l));
    }));
    if (S.staffFilter && S.staffFilter !== '__working__' && !visibleStaff().some(s => String(s.id) === S.staffFilter)) S.staffFilter = '';
    hoverCleanup.splice(0).forEach(fn=>fn());
    if(S.staffFilter&&S.staffFilter!=='__working__'&&!d.staff.some(s=>String(s.id)===S.staffFilter))S.staffFilter='';
    staffSel.innerHTML = '';
    staffSel.append(
      h('option', { value: '' }, 'Tutti i collaboratori'),
      h('option', { value: '__working__' }, 'Collaboratori al lavoro'),
      visibleStaff().map(s => h('option', { value: s.id }, s.name))
    );
    staffSel.value = S.staffFilter;
    goToday.hidden=today()>=S.from&&today()<=S.to;
    dates.select(S.date);
    mini.replaceChildren(miniCalendar({date:S.date,hours:d.hours,specialOpenings:d.special_openings,onDate:day=>{S.date=day;load();}}));
    if (can('waitlist.manage') && state.tenant.modules.waitlist !== false) {
      const wc = S.waiting?.length || 0;
      waitlistBtn.replaceChildren(icon('clock'), h('span', { class: 'agenda-waitlist-cnt', text: String(wc) }));
      waitlistBtn.title = wc ? `${wc} iscrizioni alla lista d’attesa (apri elenco)` : 'Lista d’attesa vuota (aggiungi cliente)';
    }
    const pend = d.appointments.filter(a => a.status === 'in_attesa' && apptInSalon(a)).length;
    pendingBtn.textContent = ''; pendingBtn.append(icon('bell'), `Da confermare: ${pend}`); pendingBtn.classList.toggle('primary', pend > 0);
    if (S.view === 'day') label.textContent = longDate(S.date);
    else if (S.view === 'week') label.textContent = `${longDate(S.from).replace(/ \d{4}$/, '')} – ${longDate(S.to)}`;
    else label.textContent = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(S.date.slice(0, 8) + '15T00:00:00Z'));
    const key=`${S.view}:${S.date}:${S.locFilter}:${S.staffFilter}`,old=cal.querySelector('.cal');
    const scroll=old&&S.renderKey===key?{top:old.scrollTop,left:old.scrollLeft}:null;S.renderKey=key;
    cal.innerHTML = '';
    if (S.view === 'month') return cal.appendChild(monthView());
    cal.appendChild(gridView(scroll));
    blocks.render();
  }

  // ------------------------------------------------------------ vista mese
  function monthView() {
    const d = S.data; const grid = h('div', { class: 'month' });
    ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].forEach(x => grid.appendChild(h('div', { class: 'mh', text: x })));
    const month = S.date.slice(0, 7);
    for (let i = 0; i < 42; i++) {
      const day = addDays(S.from, i);
      const list = d.appointments.filter(a => localParts(a.starts_at).date === day && apptInSalon(a) && (!S.staffFilter || S.staffFilter === '__working__' || String(a.staff_id) === S.staffFilter||a.services.some(s=>String(s.staff_id)===S.staffFilter)));
      const closed = !salonWindowsFor(day).length;
      grid.appendChild(h('div', { class: `md${day.slice(0, 7) !== month ? ' out' : ''}${day === today() ? ' today' : ''}`, onclick: () => { S.date = day; S.view = 'day'; pref('agenda_view', 'day'); load(); } },
        h('b', { text: String(+day.slice(8)) }), closed ? h('div', { class: 'small muted', text: 'Chiuso' }) : null,
        list.length ? h('div', null, h('span', { class: 'cnt', text: `${list.length} app.` })) : null,
        list.slice(0, 3).map(a => h('div', { class: 'small',title:a.source==='online'?'Prenotazione online':'Inserita dal salone', style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, h('span', { class: `dot origin-${a.source==='online'?'online':'staff'}`, style: { marginRight: '4px' } }), `${fmtTime(a.starts_at)} ${a.first_name || ''}`))));
    }
    return grid;
  }

  function salonWindowsFor(dateStr) {
    const sp = (S.data?.special_openings || []).find(x => x && x.date === dateStr && x.open && x.close);
    if (sp) return [[toMin(sp.open), toMin(sp.close)]];
    return (S.data?.hours?.[weekday(dateStr)] || []).map(([a, b]) => [toMin(a), toMin(b)]);
  }
  function staffScheduleFor(st, dateStr, salon) {
    const wd = String(weekday(dateStr));
    if (st && st.schedule && Object.prototype.hasOwnProperty.call(st.schedule, wd)) {
      return (st.schedule[wd] || []).map(([a, b]) => [toMin(a), toMin(b)]);
    }
    return salon;
  }
  function isStaffWorkingOn(st, dateStr) {
    const salon = salonWindowsFor(dateStr);
    if (!salon.length) return false;
    const sch = staffScheduleFor(st, dateStr, salon);
    if (!sch.length) return false;
    const openMin = Math.min(...salon.map(x => x[0])), closeMax = Math.max(...salon.map(x => x[1]));
    const fullDayOff = (S.data?.absences || []).some(ab => {
      if (ab.staff_id && ab.staff_id !== st.id) return false;
      const ds = localParts(new Date(ab.starts_at)), de = localParts(new Date(ab.ends_at));
      if (ds.date > dateStr || de.date < dateStr) return false;
      const sm = ds.date < dateStr ? 0 : toMin(ds.time), em = de.date > dateStr ? 1440 : toMin(de.time);
      return sm <= openMin && em >= closeMax;
    });
    return !fullDayOff;
  }

  // ------------------------------------------------------------ vista giorno/settimana
  function gridView(scroll) {
    const d = S.data;
    let cols;
    const staffList = visibleStaff().filter(s => {
      if (S.staffFilter === '__working__') return S.view !== 'day' || isStaffWorkingOn(s, S.date);
      return !S.staffFilter || String(s.id) === S.staffFilter;
    });
    if (S.view === 'day') cols = staffList.map(s => ({ key: `s${s.id}`, date: S.date, staffId: s.id, title: String(s.name || '').toUpperCase(), staff: s }));
    else cols = Array.from({ length: 7 }, (_, i) => { const day = addDays(S.from, i); return { key: `d${day}`, date: day, staffId: S.staffFilter && S.staffFilter !== '__working__' ? +S.staffFilter : null, title: `${WD[weekday(day)]} ${+day.slice(8)}/${+day.slice(5, 7)}`.toUpperCase(), today: day === today() }; });
    if (!cols.length) return h('div', { class: 'card empty', text: S.locFilter ? 'Nessun operatore attivo in questo salone: assegnalo alla sede in “Staff e turni”.' : 'Nessun operatore attivo: aggiungilo in “Staff e turni”.' });

    // fascia oraria visualizzata: esattamente apertura..chiusura del salone (o apertura straordinaria del giorno)
    let minS = 24 * 60, maxE = 0;
    const visibleDates = [...new Set(cols.map(c => c.date))];
    for (const day of visibleDates) {
      for (const [a, b] of salonWindowsFor(day)) { minS = Math.min(minS, a); maxE = Math.max(maxE, b); }
    }
    if (minS >= maxE) {
      for (let w = 0; w < 7; w++) for (const [a, b] of d.hours[w] || []) { minS = Math.min(minS, toMin(a)); maxE = Math.max(maxE, toMin(b)); }
    }
    for (const a of d.appointments) {
      if (!visibleDates.includes(localParts(a.starts_at).date)) continue;
      const s = toMin(localParts(a.starts_at).time);
      const e = toMin(localParts(a.ends_at).time) || 1440;
      minS = Math.min(minS, s);
      maxE = Math.max(maxE, e);
    }
    if (minS >= maxE) { minS = 8 * 60 + 30; maxE = 19 * 60; }
    minS = Math.max(0, Math.floor(minS / 15) * 15);
    maxE = Math.min(24 * 60, Math.ceil(maxE / 15) * 15);
    const height = (maxE - minS) * PPM;
    const step = 15;
    const colW = S.view === 'day' ? 'minmax(0,1fr)' : 'minmax(120px,1fr)';
    const tpl = `56px repeat(${cols.length}, ${colW})`;

    const head = h('div', { class: 'cal-head', style: { gridTemplateColumns: tpl } }, h('div'), cols.map(c => h('div', { class: 'cal-col-head', style: c.today ? { color: 'var(--accent)' } : null },
      // Clic sul nome dell'operatore: fermo per permesso, pausa pranzo, riunione, malattia…
      editable && S.view === 'day' && c.staff ? h('button', { type: 'button', class: 'cal-staff-btn', title: `Ferma ${c.staff.name}: permesso, pausa, riunione…`, onclick: () => staffBlockMenu({ date: c.date, staff: c.staff, onSaved: load }) }, c.title) : c.title)));
    const times = h('div', { class: 'cal-times', style: { height: `${height}px` } });
    for (let m = minS; m <= maxE; m += 30) times.appendChild(h('span', { class: m % 60 === 0 ? 'time-hour' : 'time-half', style: { top: `${(m - minS) * PPM}px` }, text: minToT(m) }));
    const body = h('div', { class: 'cal-body', style: { gridTemplateColumns: tpl } }, times);
    const colEls = [];
    for (const c of cols) {
      const col = h('div', { class: 'cal-col', style: { height: `${height}px` }, 'data-key': c.key });
      for (let m = minS; m < maxE; m += step) {
        const slotEl = h('div', { class: `slot${m % 30 === 0 ? ' half' : ''}${m % 60 === 0 ? ' hour' : ''}`, style: { top: `${(m - minS) * PPM}px`, height: `${step * PPM}px` } });
        if (m % 60 === 0) slotEl.appendChild(h('span', { class: 'col-hour-hint', 'aria-hidden': 'true', text: minToT(m) }));
        col.appendChild(slotEl);
      }
      // orari di chiusura, riposo operatore e fuori turno
      const salonOpen = salonWindowsFor(c.date);
      const open = openWindows(c);
      const stObj = c.staffId ? d.staff.find(s => s.id === c.staffId) : null;
      const isRestDay = !!(c.staffId && salonOpen.length && !staffScheduleFor(stObj, c.date, salonOpen).length);
      if (isRestDay) {
        col.appendChild(h('div', { class: 'staff-rest', style: { top: '0px', height: `${height}px` }, title: `${stObj?.name || 'Operatore'} · Riposo` },
          h('span', { class: 'staff-rest-label', text: 'Riposo' })));
      } else {
        let cur = minS;
        for (const [a, b] of open.concat([[maxE, maxE]])) {
          if (a > cur) {
            const insideSalon = salonOpen.some(([sa, sb]) => sa < a && sb > cur);
            col.appendChild(h('div', { class: `closed${insideSalon && c.staffId ? ' out-of-shift' : ''}`, style: { top: `${(cur - minS) * PPM}px`, height: `${(a - cur) * PPM}px` } },
              insideSalon && c.staffId && (a - cur) >= 30 ? h('span', { class: 'out-of-shift-label', text: 'Fuori turno' })
                : (!salonOpen.length && cur === minS ? h('span', { class: 'closed-day-label', text: 'Chiuso' }) : null)));
          }
          cur = Math.max(cur, b);
        }
      }
      // assenze (Ferie, Permesso con orario, Assente, Chiusura)
      const KIND_LABEL = { ferie: 'Ferie', permesso: 'Permesso', malattia: 'Malattia', ritardo: 'Ritardo', chiusura: 'Chiuso', altro: 'Assente' };
      for (const ab of d.absences) {
        if (ab.staff_id && c.staffId && ab.staff_id !== c.staffId) continue;
        if (ab.staff_id && !c.staffId && S.view === 'week') continue;
        const s = new Date(ab.starts_at), e = new Date(ab.ends_at);
        const ds = localParts(s), de = localParts(e);
        if (ds.date > c.date || de.date < c.date) continue;
        const sm = ds.date < c.date ? minS : toMin(ds.time), em = de.date > c.date ? maxE : toMin(de.time);
        const kLab = ab.is_agenda_block ? 'Blocco' : (KIND_LABEL[ab.kind] || ab.kind);
        const timeRange = ab.kind === 'permesso' ? ` (${fmtTime(s)}–${fmtTime(e)})` : '';
        col.appendChild(h('button', { type: 'button', class: `absence abs-${ab.kind}`, onclick: e => { e.stopPropagation(); viewBlock(ab, load); }, style: { top: `${(Math.max(sm, minS) - minS) * PPM}px`, height: `${(Math.min(em, maxE) - Math.max(sm, minS)) * PPM}px` }, text: `${kLab}${timeRange}${ab.reason && ab.reason.toLowerCase() !== kLab.toLowerCase() ? ' · ' + ab.reason : ''}` }));
      }
      // UN BOX PER OGNI SERVIZIO (mai più servizi nello stesso box)
      const projected=d.appointments.flatMap(a=>{
        const rows=a.services||[];
        if(!rows.length)return[a];
        return rows.map(row=>{
          const sid=row.staff_id||a.staff_id;
          return {
            ...a,
            shared_projection:rows.length>1,
            service_item:row,
            staff_id:sid,
            staff_name:row.staff_name||d.staff.find(s=>s.id===sid)?.name||a.staff_name,
            services:[row],
            starts_at:row.starts_at||a.starts_at,
            ends_at:row.ends_at||a.ends_at,
          };
        });
      });
      const list = projected.filter(a => localParts(a.starts_at).date === c.date && (!c.staffId || a.staff_id === c.staffId) && staffIdInSalon(a.staff_id) && apptInSalon(a) && (S.view === 'day' || !S.staffFilter || S.staffFilter === '__working__' || String(a.staff_id) === S.staffFilter))
        .map(a => {
          const sMin = toMin(localParts(a.starts_at).time);
          const rawEnd = Math.max(sMin + 10, toMin(localParts(a.ends_at).time) || 1440);
          const posaMin = a.service_item && a.service_item.processing_min > 0 ? Math.min(a.service_item.processing_min, Math.max(0, rawEnd - sMin - 5)) : 0;
          // L'altezza del box è proporzionale alla sola durata di lavoro; la posa è spazio vuoto sotto il box.
          const workEnd = Math.max(sMin + 10, rawEnd - posaMin);
          return { a, s: sMin, e: workEnd };
        }).sort((x, y) => x.s - y.s);
      layoutLanes(list);
      for (const it of list) col.appendChild(apptEl(it, minS, c));
      if (c.date === today()) { const nm = toMin(localParts(new Date()).time); if (nm > minS && nm < maxE) col.appendChild(h('div', { class: 'now-line', style: { top: `${(nm - minS) * PPM}px` } })); }
      if (editable) col.addEventListener('click', ev => {
        if(blocks.active)return;
        if(placement.active){placement.choose(ev);return;}
        if (ev.target.closest('.appt,.staff-rest,.absence')) return;
        const r = col.getBoundingClientRect();
        const m = Math.floor(((ev.clientY - r.top) / PPM + minS) / 15) * 15;
        const targetStaff = c.staffId || (S.staffFilter && S.staffFilter !== '__working__' ? +S.staffFilter : (visibleStaff()[0] || d.staff[0] || {}).id);
        quickCreatePanel?.close();
        quickCreatePanel = openQuickCreate({
          colEl: col,
          date: c.date,
          time: minToT(m),
          staffId: targetStaff,
          minS,
          ppm: PPM,
          staff: d.staff,
          services,
          onSaved: async targetDate => { S.date = targetDate; await load(); },
          onMoreOptions: pre => newAppointment(pre),
        });
      });
      if(editable)blocks.bind(col,c);
      colEls.push({ el: col, c });
      body.appendChild(col);
    }
    const wrap = h('div', { class: 'cal' }, h('div', { class: 'cal-grid' }, head, body));
    S.geom = { minS, step, colEls };
    // scorri all'orario attuale o all'apertura
    requestAnimationFrame(() => {if(!wrap.isConnected)return;if(scroll){wrap.scrollTop=scroll.top;wrap.scrollLeft=scroll.left;return;} const nm = toMin(localParts(new Date()).time);
      wrap.scrollTop=Math.max(0,S.date===today()?(nm-minS)*PPM-wrap.clientHeight/2+40:(((cols[0]&&openWindows(cols[0])[0])||[minS])[0]-minS)*PPM);});
    return wrap;
  }

  function openWindows(c) {
    const salon = salonWindowsFor(c.date);
    if (!c.staffId) return salon;
    const st = S.data.staff.find(s => s.id === c.staffId);
    const sch = staffScheduleFor(st, c.date, salon);
    const out = [];
    for (const [a, b] of salon) for (const [x, y] of sch) { const s = Math.max(a, x), e = Math.min(b, y); if (e > s) out.push([s, e]); }
    return out.sort((p, q) => p[0] - q[0]);
  }

  function layoutLanes(list) {
    let group = [], end = -1;
    const flush = () => { const lanes = []; for (const it of group) { let l = lanes.findIndex(x => x <= it.s); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = it.e; it.lane = l; } group.forEach(it => { it.lanes = lanes.length; }); group = []; };
    for (const it of list) { if (it.s >= end && group.length) flush(); group.push(it); end = Math.max(end, it.e); }
    if (group.length) flush();
  }

  function apptEl(it, minS, col) {
    const a = it.a;
    const isPaid = !!(a.is_paid || a.status === 'completato');
    const isPastDay = localParts(a.starts_at).date < today();
    const source = isPaid ? 'paid' : isPastDay ? 'past' : (a.source === 'online' ? 'online' : 'staff');
    const sourceLabel = isPaid ? 'Concluso / pagato' : isPastDay ? `Giorno passato · ${a.source === 'online' ? 'prenotazione online' : 'inserito dal salone'}` : (a.source === 'online' ? 'Prenotazione online' : 'Inserito dal salone');
    const height = Math.max(18, (it.e - it.s) * PPM - 2);
    const sRow = a.service_item || (a.services || [])[0];
    const indicators = [a.is_new_customer ? 'Nuovo cliente' : null, a.is_paid ? 'Pagato' : null, a.recurrence_group ? 'Ricorrente' : null,
      a.internal_notes || a.customer_notes || a.customer_profile_notes || a.customer_profile_preferences ? 'Contiene note' : null].filter(Boolean);
    const accessibleName = `${fmtTime(a.starts_at)}–${fmtTime(a.ends_at)} · ${[a.last_name, a.first_name].filter(Boolean).join(' ') || 'Cliente di passaggio'} · ${sRow ? sRow.name : ''} · ${STATUS[a.status]?.[0] || a.status} · ${sourceLabel}${indicators.length ? ' · ' + indicators.join(' · ') : ''}`;
    const posaWin = editable && sRow && sRow.processing_min > 0
      ? (S.data?.processing_windows || []).find(w => w.appointment_id === a.id && w.staff_id === a.staff_id && +new Date(w.starts_at) >= +new Date(a.starts_at) && +new Date(w.ends_at) <= +new Date(a.ends_at))
      : null;
    const onPosaClick = posaWin ? ev => {
      if (blocks.active) return;
      if (placement.active) { placement.choose(ev); return; }
      const from = localParts(posaWin.starts_at), to = localParts(posaWin.ends_at);
      newAppointment({ date: from.date, time: from.time, staff_id: posaWin.staff_id, processing_window: { date: from.date, start: from.time, end: to.time } });
    } : null;
    const workMin = Math.max(5, it.e - it.s);
    const compact15 = workMin <= 15;
    const boxHeight = Math.max(20, Math.round(workMin * PPM) - 8);
    const el = h('div', { class: `appt st-${a.status} source-${source}${compact15 ? ' appt-15' : ''}`, 'data-source': source, 'data-appointment-id': a.id, 'data-service-item-id': sRow?.id || '', tabindex: '0', role: 'button', 'aria-label': accessibleName, title: accessibleName,
      style: { top: `${Math.round((it.s - minS) * PPM) + 4}px`, height: `${boxHeight}px`, left: `calc(${it.lane / it.lanes * 100}% + 4px)`, width: `calc(${100 / it.lanes}% - 8px)`, right: 'auto' } },
      appointmentCardContent(a, { services, categories, compact15 }));
    // Come su B-Vanity: icona WhatsApp con il numero di promemoria mandati
    if (!compact15 && workMin >= 30) { const wa = whatsappReminderBadge(a); if (wa) el.appendChild(wa); }
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAppt(a.id, sRow?.id); } });
    // Ogni servizio è un box indipendente: si sposta e si allunga da solo, anche se fa parte di un appuntamento con più servizi.
    const movable = editable && !a.shared_readonly && !['completato', 'cancellato', 'assente'].includes(a.status);
    if (movable) { const rz = h('div', { class: 'resize', title: 'Trascina per cambiare la durata' }); el.appendChild(rz); enableResize(rz, el, it); }
    enableDrag(el, it, col, movable, sRow?.id);
    hoverCleanup.push(appointmentHover(el, a));
    return el;
  }

  // ------------------------------------------------------------ drag & drop
  function enableDrag(el, it, col, movable, serviceItemId) {
    // Evita spostamenti involontari: col mouse il trascinamento parte solo oltre 10 px;
    // al tocco serve una pressione prolungata, altrimenti il gesto resta uno scorrimento dell'agenda.
    el.addEventListener('touchmove', e => { if (el.classList.contains('dragging')) e.preventDefault(); }, { passive: false });
    el.addEventListener('pointerdown', ev => {
      if(placement.active||blocks.active)return;
      if (ev.target.classList.contains('resize') || ev.target.closest('.appt-posa-zone,.wa-badge') || ev.button !== 0) return;
      const sx = ev.clientX, sy = ev.clientY; let dragging = false; let target = null; let moved = false;
      const touch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
      let armed = !touch;
      const hold = touch && movable ? setTimeout(() => { if (!moved) { armed = true; el.classList.add('drag-ready'); navigator.vibrate?.(15); } }, 400) : null;
      const { colEls } = S.geom;const step=5;
      const startDrag = () => { dragging = true; el.classList.remove('drag-ready'); el.classList.add('dragging'); try { el.setPointerCapture(ev.pointerId); } catch {} };
      const move = e => {
        const dx = e.clientX - sx, dy = e.clientY - sy;
        const dist = Math.hypot(dx, dy);
        if (!dragging && dist > 8) moved = true;
        if (!dragging && movable && armed && dist > (touch ? 4 : 10)) startDrag();
        if (!dragging) return;
        const snap = Math.round(dy / PPM / step) * step;
        el.style.transform = `translate(${dx}px, ${snap * PPM}px)`;
        const over = colEls.find(x => { const r = x.el.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right; });
        colEls.forEach(x => x.el.classList.toggle('drop', x === over));
        target = over ? { c: over.c, delta: snap } : null;
      };
      const up = async e => {
        clearTimeout(hold); el.classList.remove('drag-ready');
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        S.geom.colEls.forEach(x => x.el.classList.remove('drop'));
        if(e.type==='pointercancel'){el.classList.remove('dragging');el.style.transform='';return;}
        if (!dragging) { if (!touch || !moved) openAppt(it.a.id, serviceItemId); return; }
        el.classList.remove('dragging');
        if (!target || (target.delta === 0 && target.c.key === col.key)) { el.style.transform = ''; return; }
        const newMin = it.s + target.delta;
        const body = { date: target.c.date, time: minToT(newMin), version: it.a.version };
        if (target.c.staffId && target.c.staffId !== it.a.staff_id) body.staff_id = target.c.staffId;
        el.style.transform = '';
        if (newMin < 0 || newMin > 1435) return;
        try {
          if (it.a.shared_projection && serviceItemId) moveServiceItem(it, body);
          else await placement.confirm(it.a,'move',{...body,staff_id:body.staff_id||it.a.staff_id});
        } catch (e) { toastErr(e); load(); }
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }
  // Sposta un solo servizio di un appuntamento con più servizi (stessa giornata), dopo conferma.
  function moveServiceItem(it, body) {
    const a = it.a, item = a.service_item;
    if (body.date !== localParts(item.starts_at).date) { toast('Un singolo servizio si sposta solo nella stessa giornata. Per cambiare giorno usa “Riprogramma” dall’appuntamento.', 'warn'); return; }
    const staffId = body.staff_id || a.staff_id, staffName = (S.data?.staff || []).find(s => s.id === +staffId)?.name || a.staff_name;
    const save = button('Conferma spostamento', async () => {
      await patch(`/api/admin/appointments/${a.id}/services/${item.id}`, { time: body.time, staff_id: +staffId, version: a.version });
      dialog.close(); toast('Servizio spostato', 'ok'); load();
    }, 'btn primary');
    const dialog = modal({ title: 'Conferma spostamento servizio', body: h('div', { class: 'stack' },
      h('strong', { text: `${fullName(a) || 'Cliente di passaggio'} · ${item.name}` }),
      h('p', { text: `Da: ${fmtTime(item.starts_at)}–${fmtTime(item.ends_at)} · ${a.staff_name}` }),
      h('p', { text: `A: ${body.time} · ${staffName}` }),
      h('p', { class: 'small muted', text: 'Si sposta solo questo servizio: gli altri servizi dell’appuntamento restano dove sono.' })),
      footer: [button('Annulla', () => dialog.close()), save] });
  }
  function enableResize(handle, el, it) {
    handle.addEventListener('pointerdown', ev => {
      ev.stopPropagation(); handle.setPointerCapture(ev.pointerId);
      // La durata parte da quella reale (non dall'altezza disegnata del box) e cambia solo con un trascinamento vero.
      const sy = ev.clientY; const h0 = el.style.height; const base = it.e - it.s; let newDur = base; let active = false;
      const move = e => {
        const dy = e.clientY - sy;
        if (!active && Math.abs(dy) < 6) return;
        active = true; el.classList.add('resizing');
        const step = 5; newDur = Math.max(step, Math.round((base + dy / PPM) / step) * step);
        el.style.height = `${Math.max(20, Math.round(newDur * PPM) - 8)}px`;
      };
      const up = async e => {
        el.classList.remove('resizing');
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up);handle.removeEventListener('pointercancel',up);
        if(e.type==='pointercancel'||!active){el.style.height=h0;return;}
        if (newDur === it.e - it.s) return;
        try {
          const item = it.a.shared_projection ? it.a.service_item : null;
          // La maniglia misura il solo lavoro: l'eventuale posa sotto il box resta invariata.
          const posa = item ? Math.max(0, Math.round((new Date(item.ends_at) - new Date(item.starts_at)) / 60000) - (it.e - it.s)) : 0;
          const r = item
            ? await patch(`/api/admin/appointments/${it.a.id}/services/${item.id}`, { duration_min: newDur + posa, version: it.a.version })
            : await patch(`/api/admin/appointments/${it.a.id}`, { duration_min: newDur, version: it.a.version });
          toast(`Durata: ${dur(newDur)}`, 'ok'); if (r.email_warning) toast(r.email_warning, 'warn');
        } catch (e) { toastErr(e); }
        load();
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);handle.addEventListener('pointercancel',up);
    });
  }
  // ------------------------------------------------------------ dettaglio appuntamento
  async function openAppt(id, focusItemId = null) {
    try{
      detailPanel=await appointmentPanel(id,{focusItemId,onChange:load,onPlace:(a,mode)=>{
        if(S.view==='month'){S.view='week';load();}
        placement.start(a,mode);
      }});
    }catch(e){toastErr(e);}
  }

  // ------------------------------------------------------------ nuovo appuntamento
  async function newAppointment(pre) {
    if(!editable)return;
    return appointmentCreate({pre,date:S.date,services,staff:S.data?.staff||await cached('staff','/api/admin/staff'),
      onSaved:async date=>{S.date=date;await load();}});
  }

  async function showPending() {
    const list = S.data.appointments.filter(a => a.status === 'in_attesa' && apptInSalon(a));
    const body = h('div');
    if (!list.length) body.append(h('div', { class: 'empty', text: 'Nessuna richiesta da confermare nel periodo visualizzato' }));
    list.forEach(a => body.append(h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('strong', { text: fullName(a) }), h('div', { class: 'small muted', text: `${fmtDateTime(a.starts_at)} · ${a.services.map(s => s.name).join(', ')} · ${a.staff_name}` })),
      editable ? h('button', { class: 'btn sm primary', onclick: async () => { try { const r = await post(`/api/admin/appointments/${a.id}/status`, { status: 'confermato', version: a.version }); toast('Confermato', 'ok'); if (r.email_warning) toast(r.email_warning, 'warn'); m.close(); load(); } catch (e) { toastErr(e); } } }, 'Conferma') : null,
      h('button', { class: 'btn sm', onclick: () => { m.close(); openAppt(a.id); } }, 'Apri'))));
    const m = modal({ title: 'Da confermare', body });
  }

  function searchDialog() {
    const res = h('div');
    const m = modal({ title: 'Cerca appuntamenti', body: [searchBox('Cognome, nome o telefono del cliente', async q => {
      res.innerHTML = ''; if (q.length < 2) return;
      try {
        const list = await get(`/api/admin/appointments/search?q=${encodeURIComponent(q)}`);
        if (!list.length) res.append(h('div', { class: 'empty', text: 'Nessun risultato' }));
        list.forEach(a => res.append(h('div', { class: 'list-row', style: { cursor: 'pointer' }, onclick: () => { m.close(); S.date = localParts(a.starts_at).date; S.view = 'day'; load().then(() => openAppt(a.id)); } },
          h('div', { class: 'grow' }, h('strong', { text: fullName(a) }), h('div', { class: 'small muted', text: `${fmtDateTime(a.starts_at)} · ${a.services.map(s => s.name).join(', ')}` })), statusBadge(a.status))));
      } catch (e) { toastErr(e); }
    }), res] });
  }

  load().then(()=>{if(params[1]&&/^\d+$/.test(params[1]))openAppt(+params[1]);else if(params[1]==='nuovo')newAppointment({});else if(params[1]==='blocco'&&editable)newBlock();else if(params[1]==='multipli'&&editable)startBlocks();});
  const onRemote = () => load();
  window.addEventListener('pa:appointments', onRemote);
  window.addEventListener('pa:waitlist',onRemote);
  const shortcuts=e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||document.querySelector('.modal')||e.target.closest?.('input,textarea,select,[contenteditable=true]'))return;
    const key=e.key.toLowerCase();
    if(key==='a'&&editable){e.preventDefault();newAppointment({});}
    else if(key==='b'&&editable){e.preventDefault();newBlock();}
    else if(key==='m'&&editable){e.preventDefault();startBlocks();}
    else if(/^[1-9]$/.test(key)){const staff=visibleStaff()[+key-1];if(staff){e.preventDefault();S.staffFilter=String(staff.id);S.view='week';load();}}
    else if(key==='0'){e.preventDefault();S.view='day';S.staffFilter='';load();}
    else if(key==='arrowleft'||key==='arrowright'){e.preventDefault();S.date=addDays(S.date,key==='arrowleft'?-7:7);load();}
    else if(key==='delete'){e.preventDefault();S.renderKey=null;S.view='day';S.date=today();S.staffFilter='';load();}
    else if(key===' '){e.preventDefault();load();}
    else if((key==='/'||key==='s')&&state.me.role!=='base'){e.preventDefault();searchDialog();}
  };
  document.addEventListener('keydown',shortcuts);
  const poll = setInterval(load, 60000);
  return {canLeave:blocks.canLeave,destroy: () => {loadSeq++;dates.destroy();document.removeEventListener('keydown',shortcuts);window.removeEventListener('pa:waitlist',onRemote);window.removeEventListener('pa:appointments', onRemote); clearInterval(poll); clearInterval(clockTimer);placement.destroy();blocks.destroy();hoverCleanup.splice(0).forEach(fn=>fn());detailPanel?.close();quickCreatePanel?.close(); } };
}
