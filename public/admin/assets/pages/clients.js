import { h, icon, get, post, put, del, can, euro, num, fmtDate, fmtDateTime, fullName, statusBadge, table, searchBox, tabs, card, kpi, form, formModal, modal, toast, toastErr, confirmDialog, promptDialog, busy, button, download, uploadImage, AUD, loading, state,confirmChanges,trackSave } from '../lib.js';

const FIELDS = [
  { name: 'first_name', label: 'Nome', required: true }, { name: 'last_name', label: 'Cognome' },
  { name: 'phone', label: 'Telefono', type: 'tel' }, { name: 'email', label: 'Email', type: 'email' },
  { name: 'birth_date', label: 'Data di nascita (facoltativa)', type: 'date' }, { name: 'audience', label: 'Categoria', type: 'select', options: Object.entries(AUD) },
  { name: 'preferences', label: 'Preferenze da rispettare', type: 'textarea', rows: 2, hint: 'Il personale autorizzato le vede nel dettaglio dell’appuntamento.', placeholder: 'Es. preferisce il pomeriggio, piega mossa, caffè senza zucchero…' },
  { name: 'notes', label: 'Note importanti per il team', type: 'textarea', rows: 2, hint: 'Allergie o sensibilità: visibili in agenda ai ruoli autorizzati.', placeholder: 'Es. allergie a prodotti, cuoio capelluto sensibile' },
  { type: 'section', label: 'Segnalazione / Blacklist' },
  { name: 'is_blacklist', label: 'Cliente in blacklist (avvisa durante la prenotazione)', type: 'checkbox', full: true },
  { name: 'blacklist_reason', label: 'Motivo blacklist (facoltativo)', placeholder: 'Es. ripetute assenze senza preavviso', full: true },
  { type: 'section', label: 'Consensi privacy' },
  { name: 'consent_privacy', label: 'Informativa privacy accettata', type: 'checkbox', full: true },
  { name: 'consent_marketing', label: 'Consenso a comunicazioni promozionali e auguri', type: 'checkbox', full: true },
  { name: 'consent_photos', label: 'Consenso a fotografie prima/dopo', type: 'checkbox', full: true },
];

export default async function (ui) {
  if(ui.params[0]){
    const limited=state.me.role==='operator';
    const parent=limited?await limitedClients({...ui,params:[]}):await list(ui);
    const body=h('div'),actions=h('div',{class:'row'});let destroying=false;const hash=location.hash;
    const m=modal({title:'Scheda cliente',size:'wide side-drawer',body,footer:[actions],beforeClose:()=>confirmChanges(body),
      onClose:()=>{if(!destroying&&location.hash===hash)location.hash='#/clienti';}});
    const child={content:body,actions,params:ui.params,setTitle:t=>{m.el.querySelector('.modal-h h2').textContent=t;}};
    const detailPage=limited?await limitedClients(child):await detail(child,+ui.params[0]);
    return {destroy:()=>{destroying=true;parent?.destroy?.();detailPage?.destroy?.();m.close();}};
  }
  if(state.me.role==='operator')return limitedClients(ui);
  return list(ui);
}

async function list({ content, actions }) {
  const S = { q: '', filter: '', audience: '', offset: 0, loc: localStorage.getItem('clienti_sede') || '' };
  const locations = await get('/api/admin/r/locations').catch(() => []);
  const salonName = l => String(l?.name || '').split(/\s+[–-]\s+/).pop();
  if (can('clients.edit')) actions.append(h('button', { class: 'btn primary', onclick: newCustomerDialog }, icon('plus'), 'Nuovo cliente'));
  if (can('settings.manage')) actions.append(button('Importa clienti B-Vanity', () => importBvanityDialog(locations, load)));
  if (can('settings.manage')) actions.append(button('Importa clienti Treatwell', () => importTreatwellDialog(load)));
  if (can('settings.manage')) actions.append(button('Importa appuntamenti B-Vanity', () => importBvanityAppointmentsDialog(load)));
  if (can('clients.export')) actions.append(button([icon('download'), 'Esporta CSV'], () => download('/api/admin/customers-export.csv', 'clienti.csv')));
  const audSel = h('select', { style: { width: 'auto' }, onchange: () => { S.audience = audSel.value; S.offset = 0; load(); } }, h('option', { value: '' }, 'Tutte le categorie'), Object.entries(AUD).map(([k, v]) => h('option', { value: k }, v)));
  const tabsBox = h('div');
  const res = h('div');
  // Sede: un pulsante per salone, come in agenda; ripremendo quello attivo si vedono i clienti di tutte e due.
  const locSeg = h('div', { class: 'seg agenda-loc-seg clients-loc-seg', role: 'group', 'aria-label': 'Sede dei clienti' });
  function drawLoc() {
    locSeg.replaceChildren(...locations.map(l => h('button', { type: 'button', class: String(l.id) === S.loc ? 'on' : '', 'aria-pressed': String(String(l.id) === S.loc),
      onclick: () => { S.loc = String(l.id) === S.loc ? '' : String(l.id); localStorage.setItem('clienti_sede', S.loc); S.offset = 0; drawLoc(); load(); } }, salonName(l))));
  }
  if (locations.length > 1) drawLoc();
  content.append(h('div', { class: 'row', style: { marginBottom: '12px' } }, searchBox('Cerca per nome, telefono, email…', q => { S.q = q; S.offset = 0; load(); }), audSel, locations.length > 1 ? locSeg : null), tabsBox, card(null, res));
  const FILTERS = [['', 'Tutti'], ['inactive', `Non tornano da ${state.tenant.modules ? '' : ''}tempo`], ['never', 'Mai venuti'], ['new', 'Nuovi (30 gg)'], ['birthday', 'Compleanno nel mese'], ['marketing', 'Con consenso marketing'], ['online', 'Prenotato online'], ['no_phone', 'Senza telefono'], ['blacklist', 'In blacklist']];
  function drawTabs() { tabsBox.innerHTML = ''; tabsBox.append(tabs(FILTERS.map(([k, l]) => [k, k === 'inactive' ? 'Inattivi' : l]), S.filter, k => { S.filter = k; S.offset = 0; drawTabs(); load(); })); }
  drawTabs();
  async function load() {
    res.innerHTML = ''; res.appendChild(loading());
    try {
      const r = await get(`/api/admin/customers?${new URLSearchParams({ q: S.q, filter: S.filter, audience: S.audience, offset: S.offset, limit: 100, ...(S.loc ? { location_id: S.loc } : {}) })}`);
      res.innerHTML = '';
      res.append(h('div', { class: 'small muted', style: { marginBottom: '8px' }, text: `${num(r.total)} clienti` }),
        table([
          { label: 'Cliente', render: c => h('div', {title:c.notes?`${fullName(c)}\n\nNote cliente:\n${c.notes}`:null}, h('strong', { text: fullName(c) }), c.is_blacklist ? h('span', { class: 'badge err', style: { marginLeft: '6px' }, text: 'Blacklist' }) : null, c.is_blacklist && c.blacklist_reason ? h('div', { class: 'small', style: { color: 'var(--err)' }, text: c.blacklist_reason }) : null, c.notes ? h('div', { class: 'small', style: { color: 'var(--warn)' }, text: '⚠ ' + c.notes.slice(0, 60) }) : null) },
          { label: 'Contatti', render: c => h('div', { class: 'small' }, c.phone || '', c.email ? h('div', { class: 'muted', text: c.email }) : null) },
          ...(locations.length > 1 ? [{ label: 'Sede', render: c => (c.location_ids || []).map(id => salonName(locations.find(l => l.id === id))).filter(Boolean).join(' · ') }] : []),
          { label: 'Categoria', render: c => c.audience ? AUD[c.audience] : '' },
          { label: 'Visite', key: 'visits', class: 'right mono' },
          ...(can('cash.reports')?[{ label: 'Speso', render: c => euro(c.spent_cents), class: 'right mono' }]:[]),
          { label: 'Ultima visita', render: c => c.last_visit_at ? fmtDate(c.last_visit_at) : h('span', { class: 'muted', text: 'mai' }) },
          { label: 'Prossimo', render: c => c.next_appointment ? fmtDateTime(c.next_appointment) : '' },
          { label: 'Punti', key: 'points', class: 'right mono' },
        ], r.rows, { onRow: c => { location.hash = `#/clienti/${c.id}`; }, empty: 'Nessun cliente trovato' }),
        r.total > 100 ? h('div', { class: 'row end', style: { marginTop: '10px' } },
          h('button', { class: 'btn sm', disabled: S.offset === 0, onclick: () => { S.offset -= 100; load(); } }, '← Precedenti'),
          h('span', { class: 'small muted', text: `${S.offset + 1}–${Math.min(S.offset + 100, r.total)}` }),
          h('button', { class: 'btn sm', disabled: S.offset + 100 >= r.total, onclick: () => { S.offset += 100; load(); } }, 'Successivi →')) : null);
    } catch (e) { res.innerHTML = ''; toastErr(e); }
  }
  load();
}

async function importBvanityAppointmentsDialog(onImported) {
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'File appuntamenti B-Vanity' });
  const status = h('div'), info = h('div');
  const go = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'Importa appuntamenti');
  let dialog, summary = null;
  file.addEventListener('change', async () => {
    summary = null; go.hidden = true; status.replaceChildren(); info.replaceChildren();
    try {
      const d = JSON.parse(await file.files[0].text());
      if (d.format !== 'bvanity-appointments') throw new Error('Questo non è il file appuntamenti di B-Vanity.');
      const now = Date.now(), visits = new Set(d.appointments.map(a => a.shop + a.group)), future = new Set(d.appointments.filter(a => Date.parse(a.end) > now).map(a => a.shop + a.group));
      summary = { visits: visits.size, future: future.size };
      info.replaceChildren(h('div', { class: 'alert info', text: `${num(visits.size)} appuntamenti (${num(future.size)} futuri, ${num(visits.size - future.size)} di storico) e ${num(d.customers.length)} schede clienti con le loro note tecniche. Quelli già importati vengono saltati.` }),
        h('p', { class: 'small muted', text: 'Lo storico entra come appuntamenti completati, senza incassi. I futuri occupano l’agenda e le prenotazioni online. Nessun messaggio viene inviato durante l’importazione.' }));
      go.hidden = false;
    } catch (e) { status.replaceChildren(h('div', { class: 'alert warn', text: e.message })); }
  });
  go.addEventListener('click', busy(go, async () => {
    if (!summary || !(await confirmDialog(`Importare ${num(summary.visits)} appuntamenti da B-Vanity?`, { ok: 'Conferma importazione' }))) return;
    try {
      const r = await fetch('/api/admin/appointments/import/bvanity', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'PromoApp', 'Content-Type': 'application/json' }, body: file.files[0] });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Importazione non riuscita.');
      await dialog.close();
      toast(`${num(data.appointments)} appuntamenti importati${data.skipped_existing ? `, ${num(data.skipped_existing)} già presenti` : ''}`, 'ok');
      if (data.unknown_services?.length || data.unknown_operators?.length) await confirmDialog(`Importazione completata. Servizi non trovati nel listino (salvati solo col nome): ${data.unknown_services.join(', ') || 'nessuno'}. Operatori non trovati: ${data.unknown_operators.join(', ') || 'nessuno'}.`, { ok: 'Ok' });
      await onImported();
    } catch (e) { status.replaceChildren(h('div', { class: 'alert warn', text: e.message })); }
  }));
  dialog = modal({ title: 'Importa appuntamenti da B-Vanity', size: 'wide',
    body: h('div', { class: 'stack' }, h('p', { class: 'small muted', text: 'Carica il file "appuntamenti-bvanity.json" preparato dall’export. Importa prima i clienti.' }),
      h('label', { class: 'field' }, h('span', { text: 'File appuntamenti' }), file), status, info),
    footer: [button('Chiudi', () => dialog.close()), go] });
}

async function importBvanityDialog(locations, onImported) {
  const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'File clienti B-Vanity' });
  const sede = h('select', { 'aria-label': 'Sede del file' }, h('option', { value: '' }, 'Scegli la sede'), locations.map(l => h('option', { value: l.id }, String(l.name || '').split(/\s+[–-]\s+/).pop())));
  const status = h('div'), previewBox = h('div', { class: 'stack' });
  const importButton = h('button', { class: 'btn primary', type: 'button', hidden: true });
  let preview = null, dialog;
  // Il file di B-Vanity si chiama "crm - … - Sede.csv": la sede si sceglie da sola quando il nome la contiene.
  file.addEventListener('change', () => {
    const n = (file.files[0]?.name || '').toLowerCase();
    const hit = locations.find(l => n.includes(String(l.name || '').split(/\s+[–-]\s+/).pop().toLowerCase()));
    if (hit) sede.value = String(hit.id);
    preview = null; importButton.hidden = true; previewBox.replaceChildren(); status.replaceChildren();
  });
  sede.addEventListener('change', () => { preview = null; importButton.hidden = true; previewBox.replaceChildren(); });
  async function send(kind, sha) {
    if (!file.files[0]) throw new Error('Seleziona il file CSV scaricato da B-Vanity.');
    if (!sede.value) throw new Error('Scegli la sede a cui appartiene il file.');
    const r = await fetch(`/api/admin/customers/import/bvanity/${kind}?location_id=${encodeURIComponent(sede.value)}`, { method: 'POST', credentials: 'same-origin',
      headers: { 'X-Requested-With': 'PromoApp', 'Content-Type': 'text/csv', ...(sha ? { 'X-Import-Sha256': sha } : {}) }, body: file.files[0] });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Importazione non riuscita.');
    return data;
  }
  const analyze = h('button', { class: 'btn', type: 'button' }, 'Analizza file');
  analyze.addEventListener('click', busy(analyze, async () => {
    try {
      preview = await send('preview'); status.replaceChildren();
      const s = preview.stats;
      previewBox.replaceChildren(
        ...(preview.already_imported ? [h('div', { class: 'alert warn', text: 'Questo file è già stato importato: non verranno creati doppioni.' })] : []),
        h('div', { class: 'alert info', text: `${preview.location}: ${num(s.record_count)} righe. ${num(preview.new_customers)} clienti nuovi, ${num(preview.merged_rows)} già presenti (stesso telefono, email o nome) che verranno uniti e riceveranno l'etichetta della sede.` }),
        h('p', { class: 'small muted', text: `Con telefono: ${num(s.with_phone)} · con email: ${num(s.with_email)} · con data di nascita: ${num(s.with_birth_date)} · venuti almeno una volta: ${num(s.with_visits)}. Ingressi e spese di B-Vanity restano nei dati originali della scheda: non diventano appuntamenti o incassi.` }));
      importButton.hidden = preview.already_imported;
      importButton.textContent = `Importa ${num(s.record_count)} righe`;
    } catch (e) { preview = null; importButton.hidden = true; status.replaceChildren(h('div', { class: 'alert warn', text: e.message })); }
  }));
  importButton.addEventListener('click', busy(importButton, async () => {
    if (!preview) return;
    if (!(await confirmDialog(`Importare i clienti di ${preview.location}? Il file contiene dati personali: verifica di avere l’autorizzazione. Non vengono inviati messaggi.`, { ok: 'Conferma importazione' }))) return;
    try {
      const r = await send('commit', preview.sha256);
      await dialog.close(); toast(`${num(r.created_count)} clienti nuovi, ${num(r.merged_count)} uniti a schede esistenti`, 'ok'); await onImported();
    } catch (e) { status.replaceChildren(h('div', { class: 'alert warn', text: e.message })); }
  }));
  dialog = modal({ title: 'Importa clienti da B-Vanity', size: 'wide',
    body: h('div', { class: 'stack' },
      h('p', { class: 'small muted', text: 'In B-Vanity: Clienti → Scarica CSV, una volta per ogni sede. Carica qui un file alla volta.' }),
      h('label', { class: 'field' }, h('span', { text: 'File CSV B-Vanity' }), file),
      h('label', { class: 'field' }, h('span', { text: 'Sede' }), sede), status, previewBox),
    footer: [button('Chiudi', () => dialog.close()), analyze, importButton] });
}

async function importTreatwellDialog(onImported) {
  const file=h('input',{type:'file',accept:'.csv,text/csv','aria-label':'File clienti Treatwell'});
  const status=h('div'),previewBox=h('div',{class:'stack'});
  const importButton=h('button',{class:'btn primary',type:'button',hidden:true});
  let preview=null,selectedFile=null,dialog;
  async function sendFile(endpoint,options={}){
    const response=await fetch(endpoint,{
      method:'POST',credentials:'same-origin',
      headers:{'X-Requested-With':'PromoApp','Content-Type':'text/csv',...(options.sha256?{'X-Import-Sha256':options.sha256}:{})},
      body:selectedFile,
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw Object.assign(new Error(data.error||'Importazione non riuscita.'),{status:response.status});
    return data;
  }
  function showPreview(data){
    preview=data;previewBox.replaceChildren();
    const s=data.stats;
    previewBox.append(
      h('div',{class:'alert info',text:`Anteprima: ${num(s.record_count)} schede. Verranno create tutte, senza unire clienti esistenti o righe duplicate.`}),
      h('div',{class:'grid g2'},
        h('div',{class:'card'},h('strong',{text:'Campi conservati'}),h('p',{class:'small muted',text:`${data.columns.length} colonne originali, inclusi i valori vuoti.`})),
        h('div',{class:'card'},h('strong',{text:'Recapiti mancanti'}),h('p',{class:'small muted',text:`${num(s.without_contact)} schede senza telefono o email.`})),
        h('div',{class:'card'},h('strong',{text:'Possibili corrispondenze'}),h('p',{class:'small muted',text:`${num(data.matching_existing_phone_customers)} telefoni e ${num(data.matching_existing_email_customers)} email già presenti; resteranno schede separate.`})),
        h('div',{class:'card'},h('strong',{text:'Ripetizioni nel CSV'}),h('p',{class:'small muted',text:`Numeri duplicati: ${num(s.duplicate_phone_groups)} gruppi (${num(s.duplicate_phone_values)} schede aggiuntive). Email duplicate: ${num(s.duplicate_email_groups)} gruppi (${num(s.duplicate_email_values)} schede aggiuntive). Le schede resteranno separate.`}))),
      h('p',{class:'small muted',text:`Campi nominativi vuoti: ${num(s.missing_first_name)} nomi e ${num(s.missing_last_name)} cognomi. Date di nascita non riconosciute: ${num(s.invalid_birth_dates)}; resteranno comunque nei dati originali.`}),
      h('p',{class:'small muted',text:'I dati originali Treatwell resteranno consultabili nella scheda cliente. Le visite e le spese importate non saranno trasformate in appuntamenti o incassi; i flag marketing originali non attiveranno comunicazioni.'}));
    if(data.already_imported){
      previewBox.prepend(h('div',{class:'alert warn',text:'Questo stesso file risulta già importato. Non verranno creati altri clienti.'}));
      importButton.hidden=true;
    }else{
      importButton.hidden=false;
      importButton.textContent=`Importa ${num(s.record_count)} schede`;
    }
  }
  file.addEventListener('change',()=>{
    selectedFile=file.files?.[0]||null;preview=null;previewBox.replaceChildren();status.replaceChildren();
    importButton.hidden=true;
    if(selectedFile)status.append(h('span',{class:'small muted',text:`${selectedFile.name} · ${(selectedFile.size/1024/1024).toFixed(2)} MB`}));
  });
  const analyze=button('Analizza file',async()=>{
    if(!selectedFile)throw new Error('Seleziona prima il CSV da importare.');
    status.replaceChildren(h('span',{class:'small muted',text:'Controllo il file e le possibili corrispondenze…'}));
    try{showPreview(await sendFile('/api/admin/customers/import/treatwell/preview'));status.replaceChildren();}
    catch(error){preview=null;importButton.hidden=true;status.replaceChildren(h('div',{class:'alert warn',text:error.message}));}
  });
  importButton.addEventListener('click',busy(importButton,async()=>{
    if(!preview||!selectedFile)return;
    const ok=await confirmDialog(
      `Importare ${num(preview.stats.record_count)} schede? Il CSV contiene dati personali: verifica di avere l’autorizzazione. Saranno conservati i campi originali e i vuoti; i duplicati resteranno separati. L’operazione non invia messaggi.`,
      {ok:'Conferma importazione'});
    if(!ok)return;
    try{
      const result=await sendFile('/api/admin/customers/import/treatwell/commit',{sha256:preview.sha256});
      await dialog.close();toast(`Importate ${num(result.imported_count)} schede clienti`,'ok');await onImported();
    }catch(error){toastErr(error);}
  }));
  dialog=modal({
    title:'Importa clienti da Treatwell',size:'wide',
    body:h('div',{class:'stack'},
      h('p',{class:'muted',text:'Seleziona l’esportazione CSV. Prima vedrai quante schede verranno create, quante non hanno recapiti e quante potrebbero coincidere con clienti già presenti. Il file non viene salvato sul server.'}),
      h('label',{class:'field'},h('span',{text:'File CSV Treatwell'}),file),status,previewBox),
    footer:[button('Chiudi',()=>dialog.close()),analyze,importButton],
  });
}

function newCustomerDialog(){
  const f=form(FIELDS,{consent_privacy:false}),matchBox=h('div'),timer={id:null};
  let match=null,sequence=0,pending=false,m;
  const save=button('Crea cliente',async()=>{
    const candidate=await lookupPhone();
    if(candidate){toast('Numero già presente: apri la scheda esistente oppure correggi il telefono.','err');return;}
    const values=f.values();
    try{
      const c=await post('/api/admin/customers',values);
      f.markClean();await m.close();location.hash=`#/clienti/${c.id}`;toast('Cliente creato','ok');
    }catch(e){
      if(e.status===409&&e.details?.id){
        const result=await get(`/api/admin/customers/match-phone?phone=${encodeURIComponent(values.phone||'')}`);
        if(result.customer){showMatch(result.customer);toast('Numero già presente: apri la scheda esistente.','err');return;}
      }
      throw e;
    }
  },'btn primary');
  const updateSave=()=>{save.disabled=pending||!!match;};
  function showMatch(c){
    match=c;pending=false;matchBox.replaceChildren(h('div',{class:'alert warn stack'},
      h('strong',{text:'Numero già associato a un cliente'}),
      h('span',{text:`${fullName(c)} · ${c.phone||''}. Apri la scheda esistente per evitare duplicati.`}),
      button('Apri scheda esistente',async()=>{f.markClean();if(await m.close())location.hash=`#/clienti/${c.id}`;},'btn sm')));
    updateSave();
  }
  async function lookupPhone(){
    const phone=f.inputs.phone.inp.value.trim(),seq=++sequence;
    if(!phone||phone.replace(/\D/g,'').length<6){match=null;pending=false;matchBox.replaceChildren();updateSave();return null;}
    pending=true;updateSave();
    try{
      const result=await get(`/api/admin/customers/match-phone?phone=${encodeURIComponent(phone)}`);
      if(seq!==sequence)return null;
      if(result.customer)showMatch(result.customer);
      else{match=null;pending=false;matchBox.replaceChildren();updateSave();}
      return result.customer||null;
    }catch(e){if(seq===sequence){pending=false;updateSave();}throw e;}
  }
  const phone=f.inputs.phone.inp;
  phone.addEventListener('input',()=>{sequence++;match=null;matchBox.replaceChildren();pending=phone.value.trim().replace(/\D/g,'').length>=6;updateSave();clearTimeout(timer.id);if(pending)timer.id=setTimeout(()=>lookupPhone().catch(toastErr),300);});
  m=modal({title:'Nuovo cliente',size:'side-drawer',body:[h('div',{class:'badge info',text:'N · Nuovo cliente'}),f.el,matchBox],
    footer:[button('Annulla',()=>m.close()),save],
    beforeClose:()=>!f.isDirty()||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true}),
    onClose:()=>clearTimeout(timer.id)});
}

async function limitedClients({content,actions,params,setTitle}){
  const box=h('div',{class:'stack'});content.append(box);
  if(!params[0]){
    let timer,sequence=0;
    const result=h('div'),search=h('input',{type:'search',placeholder:'Cerca nome o telefono…','aria-label':'Cerca i tuoi clienti'});
    box.append(search,result);
    async function load(){
      const n=++sequence;
      try{const d=await get(`/api/admin/customers?q=${encodeURIComponent(search.value)}`);if(n!==sequence)return;
        result.replaceChildren(table([{label:'Cliente',render:fullName},{label:'Telefono',key:'phone'}],d.rows,
          {onRow:c=>{location.hash=`#/clienti/${c.id}`;},empty:'Nessun cliente del tuo calendario'}));
      }catch(e){toastErr(e);}
    }
    search.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(load,250);});await load();
    return {destroy:()=>{sequence++;clearTimeout(timer);}};
  }
  const id=+params[0];actions.append(h('a',{class:'btn',href:'#/clienti'},'← Clienti'));
  async function load(){
    const d=await get(`/api/admin/customers/${id}`);setTitle(fullName(d.customer));
    const f=form([{name:'kind',label:'Tipo di nota tecnica',type:'select',empty:false,options:[['formula','Formula colore'],['tecnica','Tecnica'],['prodotti','Prodotti utilizzati']]},
      {name:'body',label:'Formula / dettagli tecnici',type:'textarea',required:true}]);
    box.replaceChildren(h('h2',{text:fullName(d.customer)}),d.customer.phone?h('a',{href:`tel:${d.customer.phone}`,text:d.customer.phone}):null,
      h('h3',{text:'Scheda tecnica colore'}),d.notes.map(n=>h('div',{class:'note-paper'},h('strong',{text:`${n.kind} · ${fmtDateTime(n.created_at)}`}),h('p',{style:{whiteSpace:'pre-wrap'},text:n.body}))),
      h('h3',{text:'Aggiungi nota tecnica'}),f.el,button('Salva nota tecnica',async()=>{await post(`/api/admin/customers/${id}/notes`,f.values());await load();toast('Nota tecnica salvata','ok');},'btn primary'));
  }
  await load();
}

async function detail({ content, actions, setTitle }, id) {
  let tab = 'profilo';
  let D;
  const body = h('div');
  actions.append(h('a', { class: 'btn', href: '#/clienti' }, '← Clienti'));
  content.append(body);
  async function load() {
    body.innerHTML = ''; body.appendChild(loading());
    try { D = await get(`/api/admin/customers/${id}`); } catch (e) { body.innerHTML = ''; return toastErr(e); }
    setTitle(fullName(D.customer));
    render();
  }
  function render() {
    const c = D.customer;
    body.innerHTML = '';
    body.append(
      h('div', { class: 'grid g4', style: { marginBottom: '16px' } },
        h('div', { class: 'card kpi' }, h('div', { class: 'lbl', text: 'Contatti' }), h('div', { style: { fontWeight: 600, marginTop: '6px' }, text: c.phone || '—' }), h('div', { class: 'small muted', text: c.email || '' }),
          h('div', { class: 'row', style: { marginTop: '8px' } }, c.phone ? h('a', { class: 'btn sm', href: `tel:${c.phone}` }, icon('phone')) : null,
            c.phone ? h('a', { class: 'btn sm', target: '_blank', rel: 'noopener', href: `https://wa.me/${c.phone.replace(/[^\d]/g, '').replace(/^(?!39)/, '39')}` }, icon('whatsapp')) : null,
            can('agenda.edit') ? h('a', { class: 'btn sm primary', href: '#/agenda' }, icon('calendar'), 'Prenota') : null)),
        kpi('Visite completate', num(c.visits), D.avg_days_between_visits ? `ogni ~${D.avg_days_between_visits} giorni` : ''),
        can('cash.reports')?kpi('Totale speso', euro(c.spent_cents), c.last_visit_at ? `ultima visita ${fmtDate(c.last_visit_at)}` : 'nessuna visita'):null,
        kpi('Punti fedeltà', num(c.points), c.next_appointment ? `prossimo: ${fmtDateTime(c.next_appointment)}` : '')),
      c.anonymized ? h('div', { class: 'alert warn', style: { marginBottom: '12px' }, text: 'Cliente anonimizzato (diritto all’oblio GDPR): i dati personali sono stati cancellati.' }) : null,
      c.notes ? h('section',{class:'note-paper customer-profile-notes',style:{marginBottom:'16px'},'aria-label':'Note cliente già presenti'},
        h('h3',{text:'Note cliente'}),
        h('p',{class:'small',text:'Note già salvate nella scheda, comprese quelle importate dal CSV. Per modificarle usa il campo “Note importanti per il team” nel Profilo.'}),
        h('div',{class:'customer-profile-notes-text',style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'320px',overflowY:'auto'},tabindex:'0',text:c.notes})) : null,
      tabs([['profilo', 'Profilo'], ['storico', `Appuntamenti (${D.appointments.length})`], ['tecnica', `Note e schede tecniche (${D.notes.length+(c.notes?1:0)})`], ['foto', `Foto (${D.photos.length})`],
        can('settings.manage')&&D.imported_sources?.length?['treatwell',D.imported_sources.every(x=>x.source==='bvanity')?'Dati originali B-Vanity':'Dati originali importati']:null,
        ['acquisti', 'Acquisti e pacchetti'], ['punti', 'Fedeltà'], can('clients.export') ? ['gdpr', 'Privacy / GDPR'] : null].filter(Boolean), tab,async k => {if(await confirmChanges(body)){tab = k; render();}}),
      ({ profilo, storico, tecnica, foto, acquisti, punti, gdpr, treatwell })[tab]());
  }
  function profilo() {
    const f = form(FIELDS, D.customer);
    const save = h('button', { class: 'btn primary' }, 'Salva modifiche');
    trackSave(save,f);
    save.addEventListener('click', busy(save, async () => { await put(`/api/admin/customers/${id}`, f.values());f.markClean(); toast('Cliente aggiornato', 'ok');load(); }));
    const c = D.customer;
    return card('Dati anagrafici', [f.el, h('div', { class: 'row between', style: { marginTop: '14px' } },
      h('span', { class: 'small muted', text: `Cliente dal ${fmtDate(c.created_at)}${c.consent_updated_at ? ' · consensi aggiornati il ' + fmtDateTime(c.consent_updated_at) : ''}` }), can('clients.edit') ? save : null)]);
  }
  function storico() {
    return card(null, table([
      { label: 'Data', render: a => fmtDateTime(a.starts_at) }, { label: 'Servizi', key: 'services' }, { label: 'Operatore', key: 'staff_name' },
      { label: 'Stato', render: a => statusBadge(a.status) }, { label: 'Importo', render: a => euro(a.total_cents), class: 'right mono' },
      { label: 'Note', render: a => h('span', { class: 'small muted', text: [a.customer_notes, a.internal_notes].filter(Boolean).join(' · ') }) },
    ], D.appointments, { empty: 'Nessun appuntamento' }));
  }
  function tecnica() {
    const kind = h('select', { style: { width: 'auto' } }, [['formula', 'Formula colore'], ['tecnica', 'Annotazione tecnica'], ['prodotti', 'Prodotti utilizzati'], ['nota', 'Nota']].map(([v, l]) => h('option', { value: v }, l)));
    const txt = h('textarea', { rows: 3, placeholder: 'Es. 6.0 + 7.3 (1:1) ossigeno 20 vol, posa 35 min. Radici: 30g…' });
    const add = h('button', { class: 'btn primary' }, 'Aggiungi');
    add.addEventListener('click', busy(add, async () => { await post(`/api/admin/customers/${id}/notes`, { kind: kind.value, body: txt.value }); toast('Salvato', 'ok'); load(); }));
    const LBL = { formula: 'Formula colore', tecnica: 'Tecnica', prodotti: 'Prodotti', nota: 'Nota' };
    return h('div', { class: 'grid g2' },
      can('clients.edit') || can('clients.notes') ? card('Nuova annotazione', h('div', { class: 'stack' }, kind, txt, h('div', { class: 'row end' }, add))) : null,
      card('Storico annotazioni e schede tecniche', D.notes.length ? h('div', null, D.notes.map(n => h('div', { class: 'list-row' }, h('div', { class: 'grow' },
        h('div', { class: 'row' }, h('span', { class: `badge ${n.kind === 'formula' ? 'info' : ''}`, text: LBL[n.kind] }), h('span', { class: 'small muted', text: `${fmtDateTime(n.created_at)} · ${n.staff_name || n.username || ''}` })),
        h('div', { style: { whiteSpace: 'pre-wrap', marginTop: '6px' }, text: n.body })),
        can('clients.edit') ? h('button', { class: 'btn sm ghost', 'aria-label': 'Elimina', onclick: async () => { if (await confirmDialog('Eliminare questa annotazione?', { danger: true })) { await del(`/api/admin/customers/${id}/notes/${n.id}`); load(); } } }, icon('trash')) : null))) : h('div', { class: 'empty', text: D.customer.notes?'Le note della scheda sono riportate nel riquadro “Note cliente” qui sopra. Nessuna annotazione aggiuntiva.':'Nessuna annotazione' })));
  }
  function foto() {
    const c = D.customer;
    const file = h('input', { type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' } });
    const lbl = h('select', { style: { width: 'auto' } }, ['Prima', 'Dopo', 'Altro'].map(x => h('option', { value: x }, x)));
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      try { const m = await uploadImage(file.files[0], true); await post(`/api/admin/customers/${id}/photos`, { media_id: m.id, label: lbl.value }); toast('Foto salvata', 'ok'); load(); } catch (e) { toastErr(e); }
    });
    return card('Foto prima / dopo', [
      !c.consent_photos ? h('div', { class: 'alert warn', text: 'Per salvare fotografie serve il consenso del cliente: registralo nel Profilo.' }) :
        h('div', { class: 'row', style: { marginBottom: '12px' } }, lbl, h('button', { class: 'btn primary', onclick: () => file.click() }, icon('plus'), 'Aggiungi foto'), file),
      D.photos.length ? h('div', { class: 'photo-grid' }, D.photos.map(p => h('figure', { style: { margin: 0 } }, h('img', { src: `/api/media/${p.media_id}`, alt: p.label || '' }),
        h('figcaption', { class: 'row between small' }, h('span', { text: `${p.label || ''} · ${fmtDate(p.created_at)}` }),
          can('clients.edit') ? h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmDialog('Eliminare la foto?', { danger: true })) { await del(`/api/admin/customers/${id}/photos/${p.id}`); load(); } } }, icon('trash')) : null)))) : h('div', { class: 'empty', text: 'Nessuna foto' })]);
  }
  function acquisti() {
    return h('div', { class: 'stack' },
      card('Pacchetti', table([{ label: 'Pacchetto', key: 'name' }, { label: 'Sedute', render: p => `${p.sessions_used} / ${p.sessions_total}` }, { label: 'Scadenza', render: p => p.expires_on ? fmtDate(p.expires_on) : '—' }, { label: 'Acquistato', render: p => fmtDate(p.created_at) }], D.packages, { empty: 'Nessun pacchetto' })),
      card('Gift card', table([{ label: 'Codice', render: g => h('span', { class: 'kbd', text: g.code }) }, { label: 'Saldo', render: g => `${euro(g.balance_cents)} / ${euro(g.initial_cents)}` }, { label: 'Stato', key: 'status' }, { label: 'Scadenza', render: g => g.expires_on ? fmtDate(g.expires_on) : '—' }], D.giftcards, { empty: 'Nessuna gift card' })),
      can('cash.use') || can('cash.reports') ? card('Acquisti', table([{ label: 'Data', render: s => fmtDateTime(s.closed_at) }, { label: 'Dettaglio', key: 'items' }, { label: 'Promo', key: 'promo' }, { label: 'Sconto', render: s => s.discount_cents ? euro(s.discount_cents) : '', class: 'right' }, { label: 'Totale', render: s => euro(s.total_cents), class: 'right mono' }], D.sales, { empty: 'Nessun acquisto registrato' })) : null);
  }
  function punti() {
    return card(`Saldo: ${num(D.customer.points)} punti`, table([{ label: 'Data', render: l => fmtDateTime(l.created_at) }, { label: 'Motivo', key: 'reason' }, { label: 'Punti', render: l => h('strong', { style: { color: l.points >= 0 ? 'var(--ok)' : 'var(--err)' }, text: (l.points > 0 ? '+' : '') + l.points }), class: 'right' }], D.ledger, { empty: 'Nessun movimento' }),
      can('marketing.manage') ? h('button', { class: 'btn sm', onclick: async () => {
        const p = await promptDialog('Rettifica punti', 'Punti da aggiungere (usa il segno meno per togliere)', '10'); if (p === null) return;
        const r = await promptDialog('Rettifica punti', 'Motivo', 'Rettifica manuale'); if (r === null) return;
        try { await post(`/api/admin/customers/${id}/points`, { points: parseInt(p, 10), reason: r }); toast('Punti aggiornati', 'ok'); load(); } catch (e) { toastErr(e); }
      } }, 'Rettifica punti') : null);
  }
  function treatwell() {
    const labels={
      firstname:'Nome originale',lastname:'Cognome originale',phonenumber:'Telefono principale',
      alternatephonenumber:'Telefono alternativo',countbookings:'Appuntamenti conteggiati da Treatwell',
      lastappointmentat:'Data appuntamento Treatwell',email:'Email',acquisitiondate:'Data di acquisizione',
      dateofbirth:'Data di nascita',gender:'Genere originale',averageexpenseamountcents:'Spesa media Treatwell (centesimi)',
      appointmentsfrequency:'Frequenza appuntamenti Treatwell',address:'Indirizzo',zipcode:'CAP',
      fiscalcode:'Codice fiscale',vatnumber:'Partita IVA',acquiredat:'Data di acquisizione secondaria',
      externalid:'ID cliente Treatwell',notes:'Note originali',howwemet:'Come è stato conosciuto il salone',
      marketingcommunicationsacceptedat:'Data consenso marketing registrata',
      marketingcommunicationsacceptedbyvenue:'Consenso registrato dal salone',
      marketingcommunicationsupdatedat:'Data aggiornamento consenso marketing',
      marketingcommunicationsupdatedbyvenue:'Consenso aggiornato dal salone',
      shouldreceivemarketingemailnotifications:'Preferenza email marketing',
      shouldreceivemarketsmsnotifications:'Preferenza SMS marketing',
      consensusnotificationservices:'Consenso notifiche servizi Treatwell',
      consensusnotificationmarketing:'Consenso marketing Treatwell',
    };
    return h('div',{class:'stack'},
      h('div',{class:'alert info',text:'Questa è una copia dei valori originali del vecchio gestionale. Vuoti, visite storiche, importi e consensi non modificano appuntamenti, cassa o invii del gestionale.'}),
      D.imported_sources.map(source=>card(source.source==='bvanity'?`B-Vanity · ${source.source_data._sede||'export clienti'} · riga ${source.row_number}`:`Esportazione Treatwell · riga ${source.row_number}`,[
        h('div',{class:'stack'},source.source_columns.map(key=>h('div',{class:'customer-source-field'},
          h('strong',{class:'small',text:labels[key]||key}),
          h('span',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'},text:source.source_data[key]===''?'(vuoto nel file)':String(source.source_data[key]??'')})))),
        source.source==='bvanity'?null:h('p',{class:'small muted',text:`Data di acquisizione Treatwell: ${source.acquisition_date||'non indicata'}`}),
      ])));
  }
  function gdpr() {
    return h('div', { class: 'grid g2' },
      card('Diritto di accesso e portabilità', [h('p', { class: 'muted', text: 'Scarica tutti i dati personali del cliente in formato leggibile (JSON) da consegnare su richiesta.' }),
        button([icon('download'), 'Esporta dati del cliente'], () => download(`/api/admin/customers/${id}/gdpr-export`, `dati-cliente-${id}.json`))]),
      card('Diritto all’oblio', [h('p', { class: 'muted', text: 'Cancella nome, contatti, note, foto e preferenze. Restano solo i dati contabili anonimi richiesti dalla legge.' }),
        h('button', { class: 'btn danger', disabled: D.customer.anonymized, onclick: async () => {
          if (!(await confirmDialog('Anonimizzare definitivamente il cliente? L’operazione non è reversibile.', { danger: true, ok: 'Anonimizza' }))) return;
          try { await post(`/api/admin/customers/${id}/anonymize`); toast('Cliente anonimizzato', 'ok'); load(); } catch (e) { toastErr(e); }
        } }, 'Anonimizza cliente'),
        h('button', { class: 'btn', style: { marginLeft: '8px' }, onclick: async () => {
          if (!(await confirmDialog('Eliminare il cliente? Possibile solo se non ha movimenti di cassa.', { danger: true, ok: 'Elimina' }))) return;
          try { await del(`/api/admin/customers/${id}`); toast('Cliente eliminato'); location.hash = '#/clienti'; } catch (e) { toastErr(e); }
        } }, 'Elimina')]),
      card('Unisci duplicato', [h('p', { class: 'muted', text: 'Se lo stesso cliente è registrato due volte, unisci lo storico in questa scheda.' }), h('button', { class: 'btn', onclick: mergeDialog }, 'Cerca duplicato')]));
  }
  function mergeDialog() {
    const res = h('div');
    const m = modal({ title: 'Unisci cliente duplicato', body: [searchBox('Cerca il duplicato…', async q => {
      res.innerHTML = ''; if (q.length < 2) return;
      const r = await get(`/api/admin/customers?q=${encodeURIComponent(q)}&limit=10`);
      r.rows.filter(c => c.id !== id).forEach(c => res.append(h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('strong', { text: fullName(c) }), h('div', { class: 'small muted', text: [c.phone, c.email].filter(Boolean).join(' · ') })),
        h('button', { class: 'btn sm primary', onclick: async () => { if (!(await confirmDialog(`Unire ${fullName(c)} in questa scheda? Il duplicato verrà eliminato.`))) return; try { await post(`/api/admin/customers/${id}/merge`, { merge_id: c.id }); m.close(); toast('Clienti uniti', 'ok'); load(); } catch (e) { toastErr(e); } } }, 'Unisci'))));
    }), res] });
  }
  load();
}
