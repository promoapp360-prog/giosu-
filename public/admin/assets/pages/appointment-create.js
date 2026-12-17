import {h,can,get,post,form,modal,button,busy,confirmDialog,toast,euro,dur,fullName,toMin,minToT,addDays,longDate,cached,invalidate,AUD} from '../lib.js';
import {servicePrice,servicePriceLabel,serviceAllowedForStaff} from './service-options.js';

export async function appointmentCreate({pre={},date,staff,services,onSaved}){
  const categories=await cached('categories','/api/admin/r/categories');
  let customer=null,mode='search',rows=[],finished=false,searchTimer,searchSequence=0;
  const customerBox=h('div'),duplicateBox=h('div'),emailNotice=h('div'),summary=h('div',{class:'stack appt-create-services'}),endSummary=h('p',{class:'small muted appt-create-end'}),repeatSummary=h('p',{class:'alert'});
  const search=h('input',{type:'search',placeholder:'Cerca per cognome, nome o telefono…','aria-label':'Cerca cliente'}),results=h('div',{class:'stack'});
  const customerNotes=h('div',{class:'stack customer-existing-notes'});
  let notesSequence=0,closed=false;
  const prefix=h('input',{type:'tel',value:'+39','aria-label':'Prefisso internazionale',style:{maxWidth:'100px'}});
  let duplicateSequence=0,duplicateTimer;
  const fields=form([{name:'first_name',label:'Nome',required:true},{name:'last_name',label:'Cognome'},{name:'phone',label:'Telefono',type:'tel'},
    ...(can('clients.edit')?[{name:'email',label:'Email',type:'email'},{name:'notes',label:'Nota cliente',type:'textarea',rows:2}]:[]),
    {name:'consent_privacy',label:'Informativa privacy consegnata',type:'checkbox'},
    ...(can('clients.edit')?[{name:'consent_marketing',label:'Consenso marketing facoltativo',type:'checkbox'}]:[])]);
  const when=form([
    {name:'date',label:'Data',type:'date',required:true},{name:'time',label:'Ora',type:'time',step:900,required:true},
    {name:'staff_id',label:'Operatore per i nuovi servizi',type:'select',empty:false,options:staff.map(s=>[s.id,s.name]),required:true},
    {name:'status',label:'Stato',type:'select',empty:false,options:[['confermato','Confermato'],['in_attesa','Da confermare'],['arrivato','Arrivato']]},
     {name:'repeat',label:'Ripeti ogni settimane',type:'number',min:1,max:12,step:1,default:1},
     {name:'repeat_until',label:'Fino al giorno (incluso)',type:'date'},
    {name:'internal_notes',label:'Nota interna',type:'textarea',rows:2},{name:'notes',label:'Nota visibile al cliente',type:'textarea',rows:2},
     ...(can('agenda.edit')?[{name:'force_outside_hours',label:'Consenti una fascia fuori turno',type:'checkbox'}]:[]),
  ],{date:pre.date||date,time:pre.time||'09:00',staff_id:pre.staff_id||staff[0]?.id,status:'confermato'});
  const window=pre.processing_window;
  if(window){when.inputs.time.inp.step=300;when.inputs.time.inp.min=window.start;when.inputs.time.inp.max=window.end;when.inputs.date.inp.min=window.date;when.inputs.date.inp.max=window.date;}
  function validateWindow(candidate=rows){
    if(!window)return;
    if(when.inputs.date.inp.value!==window.date||candidate.some(r=>toMin(r.time)<toMin(window.start)||toMin(r.time)+r.duration_min+(services.find(s=>s.id===r.service_id)?.buffer_min||0)>toMin(window.end)))
      throw new Error(`Nella posa i servizi devono terminare entro le ${window.end}, prima della ripresa del lavoro`);
  }
  let previousTime=when.inputs.time.inp.value;
  const read=()=>JSON.stringify({when:when.snapshot(),customer:customer?.id||null,mode,new:fields.snapshot(),prefix:prefix.value,rows});
  let initial;
  const save=button('Crea appuntamento',async()=>{
    if(!rows.length)throw new Error('Seleziona almeno un servizio');
     const v=when.values(),body={date:v.date,time:v.time,staff_id:+v.staff_id,status:v.status,service_rows:rows.map(r=>({...r})),
       internal_notes:v.internal_notes,notes:v.notes,force_outside_hours:v.force_outside_hours};
     validateWindow();
     if(rows.some(r=>servicePrice(services.find(s=>s.id===r.service_id),r.staff_id)===null))throw new Error('Imposta prima il prezzo del servizio per l’operatore selezionato');
     if(v.repeat_until){
       if(!v.repeat)throw new Error('Indica ogni quante settimane ripetere l’appuntamento');
       if(v.repeat_until<v.date)throw new Error('La data finale deve essere uguale o successiva alla prima data');
       body.repeat={every_weeks:+v.repeat,until:v.repeat_until};
     }
     if(v.force_outside_hours&&!await confirmDialog('Confermi un appuntamento fuori dal turno? Il sistema continuerà a bloccare ferie, pause e appuntamenti già presenti.',{ok:'Conferma fuori turno'}))return;
    if(customer)body.customer_id=customer.id;
    else if(mode==='new'){
      body.customer=fields.values();
      if(!/^\+\d{1,4}$/.test(prefix.value.trim()))throw new Error('Prefisso internazionale non valido, per esempio +39');
      if(body.customer.phone&&!body.customer.phone.trim().startsWith('+'))body.customer.phone=prefix.value.trim()+body.customer.phone.replace(/\s/g,'');
       const existing=await lookupNewCustomer(body.customer.phone);
       if(existing){toast('Numero già presente: seleziona la scheda esistente prima di creare l’appuntamento.','err');return;}
    }
     let r;
     try{r=await post('/api/admin/appointments',body);}
     catch(e){
       if(mode==='new'&&e.status===409&&e.details?.id){
         const match=await get(`/api/admin/customers/match-phone?phone=${encodeURIComponent(body.customer?.phone||'')}`);
         if(match.customer){showDuplicate(match.customer);toast('Numero già presente: seleziona la scheda esistente.','err');return;}
       }
       throw e;
     }
     finished=true;await panel.close();invalidate('customers');
    toast(r.created>1?`Creati ${r.created} appuntamenti`:'Appuntamento creato','ok');
    if(r.email_warning)toast(r.email_warning,'warn');
    if(r.skipped?.length)toast(`Non creati: ${r.skipped.map(s=>`${s.date} (${s.reason})`).join(', ')}`,'err');
    await onSaved(v.date,r.appointment);
  },'btn primary');
  const chooser=button('+ Seleziona uno o più servizi',chooseServices);
  const correlatedPrompt=h('div',{class:'stack'});
  const quickPicksBox=h('div',{class:'stack'});
  const suggestions=h('div',{class:'row'});
  const dismissedCorrelated=new Set();
  const free=button('Mostra orari liberi',async()=>{
    if(!rows.length)throw new Error('Seleziona prima i servizi');
    const v=when.values();let next=toMin(v.time);
    if(rows.some(r=>{const bad=r.staff_id!==+v.staff_id||r.duration_min!==services.find(s=>s.id===r.service_id)?.duration_min||toMin(r.time)!==next;next+=r.duration_min;return bad;}))
      throw new Error('Le righe personalizzate vengono controllate al salvataggio. Gli orari suggeriti usano durate di listino e un solo operatore.');
    const av=await get(`/api/admin/availability?date=${v.date}&services=${rows.map(r=>r.service_id).join(',')}&staff=${v.staff_id}`);
    suggestions.replaceChildren();
    if(!av.slots.length)suggestions.append(h('p',{text:'Nessun orario disponibile'}));
    const slots=window?av.slots.filter(s=>toMin(s.time)>=toMin(window.start)&&toMin(s.time)+rows.reduce((n,r)=>n+r.duration_min,0)+(services.find(s=>s.id===rows.at(-1).service_id)?.buffer_min||0)<=toMin(window.end)):av.slots;
    for(const slot of slots.slice(0,40))suggestions.append(button(slot.time,()=>{when.inputs.time.inp.value=slot.time;when.inputs.time.inp.dispatchEvent(new Event('change',{bubbles:true}));},'btn sm'));
  },'btn sm');
  const options=h('div',{class:'form-grid'});
   const forceNotice=h('p',{class:'alert warn small',text:'Consente di superare soltanto gli orari di apertura e il turno. Ferie, permessi e blocchi restano protetti.',hidden:true});
   for(const name of ['repeat','repeat_until','notes','force_outside_hours'])if(when.inputs[name])options.append(when.inputs[name].inp.closest('label'));
   if(when.inputs.force_outside_hours){
     options.append(forceNotice);
     when.inputs.force_outside_hours.inp.addEventListener('change',e=>{forceNotice.hidden=!e.target.checked;});
   }
  const internal=when.inputs.internal_notes.inp.closest('label');
  const body=h('div',{class:'stack appointment-create'},h('h3',{class:'appt-create-heading',text:'Quando'}),when.el,
    window?h('p',{class:'alert',text:`Posa – libero dalle ${window.start} alle ${window.end}. Sono proposti solo servizi compatibili con il tempo rimasto. Il lavoro deve finire prima della ripresa dell’operatore.`}):null,
    h('h3',{class:'appt-create-heading',text:'Cliente'}),customerBox,emailNotice,customerNotes,h('h3',{class:'appt-create-heading',text:'Servizi'}),summary,correlatedPrompt,chooser,quickPicksBox,
    h('p',{class:'small muted',text:'Puoi associare più servizi allo stesso appuntamento, ad esempio Colore + Piega, scegliendo un operatore diverso per ogni servizio. L’operatore in alto si applica solo ai nuovi servizi: non cambia quelli già inseriti.'}),endSummary,internal,
    h('details',{class:'stack appt-create-options'},h('summary',{text:'Ricorrenza e opzioni'}),options,repeatSummary,free,suggestions));
  const panel=modal({title:'Nuovo appuntamento',size:'wide side-drawer',body,footer:[save],
    beforeClose:()=>finished||read()===initial||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true}),
    onClose:()=>{closed=true;notesSequence++;clearTimeout(searchTimer);searchSequence++;}});
  function updateEmailNotice(){
    emailNotice.replaceChildren();
    if(customer){
      if(can('cash.use')&&!customer.email)emailNotice.append(h('p',{class:'alert warn small',text:'Email mancante nella scheda cliente: l’appuntamento verrà salvato comunque, ma conferme, modifiche e promemoria non potranno essere inviati.'}));
      else emailNotice.append(h('p',{class:'small muted',text:'Conferme, modifiche, annullamenti e promemoria (24 ore e 2 ore prima) partono automaticamente via email.'}));
    }else if(mode==='new'){
      const typed=fields.inputs.email?.inp.value.trim();
      if(fields.inputs.email&&!typed)emailNotice.append(h('p',{class:'alert warn small',text:'Senza email l’appuntamento verrà salvato comunque, ma il cliente non riceverà conferme né promemoria automatici.'}));
      else if(typed)emailNotice.append(h('p',{class:'small muted',text:'Conferme, modifiche, annullamenti e promemoria (24 ore e 2 ore prima) partono automaticamente via email.'}));
    }else if(mode==='walkin'){
      emailNotice.append(h('p',{class:'alert warn small',text:'Cliente di passaggio senza email: l’appuntamento verrà salvato, ma non partirà alcuna comunicazione automatica.'}));
    }
  }
  fields.inputs.email?.inp.addEventListener('input',updateEmailNotice);
  function renderCustomer(){
    const sequence=++notesSequence;
    customerNotes.replaceChildren();
    updateEmailNotice();
    if(customer){
      customerNotes.append(h('p',{class:'small muted',text:'Caricamento delle note già presenti…'}));
      get(`/api/admin/customers/${customer.id}`).then(d=>{
        if(closed||sequence!==notesSequence)return;
        const sections=[];
        if(d.customer.preferences)sections.push(h('section',{class:'note-paper'},h('strong',{text:'Preferenze del cliente'}),h('p',{style:{whiteSpace:'pre-wrap'},text:d.customer.preferences})));
        if(d.customer.notes)sections.push(h('section',{class:'note-paper'},h('strong',{text:'Note già presenti nella scheda cliente'}),h('p',{style:{whiteSpace:'pre-wrap'},text:d.customer.notes})));
        for(const n of d.notes||[])sections.push(h('section',{class:'note-paper'},h('strong',{text:n.kind==='nota'?'Nota cliente':`Scheda tecnica · ${n.kind}`}),h('p',{style:{whiteSpace:'pre-wrap'},text:n.body})));
        customerNotes.replaceChildren(...(sections.length?sections:[h('p',{class:'small muted',text:'Nessuna nota precedente disponibile per questo cliente.'})]));
      }).catch(e=>{if(!closed&&sequence===notesSequence)customerNotes.replaceChildren(h('p',{class:'alert warn',text:`Impossibile caricare le note: ${e.message}`}));});
    }
    customerBox.replaceChildren();
    if(customer){
      const signals=[];
      const txt=`${customer.notes||''} ${customer.preferences||''}`.toLowerCase();
      if(customer.is_blacklist)signals.push(h('span',{class:'badge err',text:'⛔ Blacklist'}));
      if(customer.is_new_customer)signals.push(h('span',{class:'badge info',text:'✨ Nuovo cliente'}));
      if(customer.birth_date&&String(customer.birth_date).slice(5,7)===new Date().toISOString().slice(5,7))signals.push(h('span',{class:'badge ok',text:'🎂 Compleanno'}));
      if(customer.preferences)signals.push(h('span',{class:'badge',text:'★ Preferenze'}));
      if(/ritard|tardi/.test(txt))signals.push(h('span',{class:'badge warn',text:'⏰ Ritardatario'}));
      if(/difficil|attenzion|allerg/.test(txt))signals.push(h('span',{class:'badge warn',text:'⚠ Attenzione'}));
      customerBox.append(
        h('div',{class:'alert row between'},h('div',{class:'row'},customer.is_new_customer?h('span',{class:'badge info',text:'N'}):null,h('strong',{text:fullName(customer)})),button('Cambia',()=>{customer=null;renderCustomer();},'btn sm')),
        signals.length?h('div',{class:'client-signals'},signals):null,
        customer.is_blacklist?h('div',{class:'alert err small',text:`Attenzione: cliente in blacklist${customer.blacklist_reason?` — ${customer.blacklist_reason}`:''}.`}):null
      );
    }
    else if(mode==='new')customerBox.append(h('div',{class:'badge info',text:'N · Nuovo cliente'}),h('label',{class:'field'},h('span',{text:'Prefisso internazionale'}),prefix),fields.el,duplicateBox,
      h('a',{href:'/privacy',target:'_blank',rel:'noopener',text:'Informativa GDPR e privacy'}),
      button('Cerca cliente esistente',()=>{mode='search';renderCustomer();},'btn sm'));
    else if(mode==='walkin')customerBox.append(h('p',{class:'alert',text:'Cliente di passaggio: nessuna anagrafica verrà creata.'}),button('Associa un cliente',()=>{mode='search';renderCustomer();},'btn sm'));
    else customerBox.append(search,results,button('+ Crea nuovo cliente',()=>{mode='new';renderCustomer();},'btn sm'),
      button('Cliente senza appuntamento',()=>{mode='walkin';customer=null;renderCustomer();},'btn sm'));
  }
  search.addEventListener('input',()=>{
    clearTimeout(searchTimer);const seq=++searchSequence;
    searchTimer=setTimeout(async()=>{results.replaceChildren();if(search.value.trim().length<2)return;
      try{const r=await get(`/api/admin/customers?q=${encodeURIComponent(search.value.trim())}&limit=8`);if(seq!==searchSequence)return;
        results.replaceChildren(...r.rows.map(c=>button(`${c.is_new_customer?'N · ':''}${fullName(c)} · ${c.phone||''}`,()=>{customer=c;renderCustomer();},'pick')));
        if(!r.rows.length)results.append(h('p',{text:'Nessun cliente trovato'}));
      }catch(e){if(seq===searchSequence)toast(e.message,'err');}
    },250);
  });
  fields.inputs.phone.inp.addEventListener('input',()=>{
    duplicateSequence++;clearTimeout(duplicateTimer);duplicateBox.replaceChildren();
    if(fields.inputs.phone.inp.value.trim().replace(/\D/g,'').length<6)return;
    duplicateTimer=setTimeout(()=>lookupNewCustomer().catch(e=>toast(e.message,'err')),300);
  });
  prefix.addEventListener('input',()=>{if(mode==='new'&&fields.inputs.phone.inp.value.trim())fields.inputs.phone.inp.dispatchEvent(new Event('input'));});
  async function lookupNewCustomer(phoneValue=fields.inputs.phone.inp.value){
    const raw=String(phoneValue||'').trim();
    if(raw.replace(/\D/g,'').length<6){duplicateBox.replaceChildren();return null;}
    const phone=raw.startsWith('+')?raw:`${prefix.value.trim()}${raw.replace(/\s/g,'')}`;
    const seq=++duplicateSequence;
    const result=await get(`/api/admin/customers/match-phone?phone=${encodeURIComponent(phone)}`);
    if(seq!==duplicateSequence)return null;
    if(result.customer)showDuplicate(result.customer);
    else duplicateBox.replaceChildren();
    return result.customer||null;
  }
  function showDuplicate(c){
    duplicateBox.replaceChildren(h('div',{class:'alert warn stack'},
      h('strong',{text:'Questo numero è già registrato'}),
      h('span',{text:`${fullName(c)} · ${c.phone||''}. Seleziona la scheda esistente per non creare un duplicato.`}),
      button('Seleziona scheda esistente',()=>{customer=c;mode='search';renderCustomer();},'btn sm')));
  }
  function expandMandatoryChain(rootIds){
    const out=[],seen=new Set();
    const visit=(id,isAuto)=>{
      if(seen.has(id))return;
      const s=services.find(x=>x.id===id&&x.active);
      if(!s)return;
      seen.add(id);
      out.push({service:s,auto:isAuto});
      for(const reqId of (s.mandatory_service_ids||[]))visit(reqId,true);
    };
    for(const id of rootIds)visit(id,false);
    return out;
  }
  function pickStaffFor(service,preferredId){
    if(serviceAllowedForStaff(service,preferredId)&&servicePrice(service,preferredId)!==null)return preferredId;
    const alt=staff.find(p=>serviceAllowedForStaff(service,p.id)&&servicePrice(service,p.id)!==null);
    return alt?alt.id:preferredId;
  }
  function addServiceOneTap(service){
    if(rows.length>=8){toast('Massimo 8 servizi per appuntamento','err');return;}
    const preferredStaff=+when.inputs.staff_id.inp.value;
    const last=rows.at(-1),start=last?toMin(last.time)+last.duration_min:toMin(when.inputs.time.inp.value);
    const candidate=rows.concat([{service_id:service.id,staff_id:pickStaffFor(service,preferredStaff),time:minToT(start),duration_min:service.duration_min}]);
    try{validateWindow(candidate);}catch(e){toast(e.message,'err');return;}
    rows=candidate;renderRows();
  }
  function renderQuickPicks(){
    const picks=services.filter(s=>s.active&&s.quick_pick);
    quickPicksBox.replaceChildren();
    if(!picks.length)return;
    quickPicksBox.append(
      h('span',{class:'small muted',text:'Più usati (un tocco per aggiungere):'}),
      h('div',{class:'quick-picks'},picks.map(s=>h('button',{type:'button',class:'quick-pick-btn',title:`${s.name} · ${dur(s.duration_min)}`,onclick:()=>addServiceOneTap(s)},
        h('span',{class:'dot',style:{background:s.color||'var(--accent)',width:'9px',height:'9px'}}),
        s.short_name||s.name.slice(0,3).toUpperCase(),
        h('span',{class:'small muted',style:{fontWeight:400},text:s.name}))))
    );
  }
  function renderCorrelatedSuggestions(){
    correlatedPrompt.replaceChildren();
    const present=new Set(rows.map(r=>r.service_id));
    const suggested=[];
    for(const r of rows){
      const s=services.find(x=>x.id===r.service_id);
      for(const reqId of (s?.mandatory_service_ids||[])){
        if(present.has(reqId)||dismissedCorrelated.has(reqId)||suggested.some(x=>x.id===reqId))continue;
        const target=services.find(x=>x.id===reqId&&x.active);
        if(target)suggested.push(target);
      }
    }
    for(const target of suggested){
      correlatedPrompt.append(h('div',{class:'alert info row between',style:{gap:'8px',flexWrap:'wrap'}},
        h('span',{class:'small',text:`Correlato consigliato: ${target.name} (${dur(target.duration_min)})`}),
        h('div',{class:'row',style:{gap:'6px'}},
          button(`+ Aggiungi ${target.short_name||target.name}`,()=>addServiceOneTap(target),'btn sm primary'),
          button('Ignora',()=>{dismissedCorrelated.add(target.id);renderCorrelatedSuggestions();},'btn sm ghost'))));
    }
  }
  function renderRows(){
    summary.replaceChildren(...rows.map((r,i)=>{
      const s=services.find(s=>s.id===r.service_id);
      const operator=h('select',{class:'service-operator',required:true,'aria-label':`Operatore per ${s.name} · servizio ${i+1}`,
        style:{minHeight:'44px',width:'100%'},onchange:e=>{r.staff_id=+e.target.value;suggestions.replaceChildren();renderRows();}},
        staff.map(person=>h('option',{value:person.id,selected:person.id===r.staff_id,text:person.name+(serviceAllowedForStaff(s,person.id)?'':' · non abilitato')+(servicePrice(s,person.id)===null?' · prezzo da impostare':'')})));
      return h('div',{class:'service-detail stack'},
        h('div',{class:'row',style:{gap:'6px',alignItems:'center'}},
          s.color?h('span',{class:'dot',style:{background:s.color,width:'10px',height:'10px'}}):null,
          h('strong',{text:s.name})),
        h('label',{class:'field'},h('span',{text:'Operatore per questo servizio'}),operator),
        h('span',{text:`${r.time} · ${dur(r.duration_min)}${s.processing_min?` (incl. ${s.processing_min}' posa)`:''}${s.buffer_min?` · pulizia ${s.buffer_min}'`:''}${can('cash.use')?' · '+servicePriceLabel(s,r.staff_id):''}`}),
        h('div',{class:'row'},button('Modifica servizio',()=>editRow(i),'btn sm'),button('Rimuovi servizio',()=>{rows.splice(i,1);if(i===0&&rows.length){when.inputs.time.inp.value=rows[0].time;previousTime=rows[0].time;}renderRows();},'btn sm danger')));
    }));
    renderCorrelatedSuggestions();
    renderQuickPicks();
    save.disabled=!rows.length;
    if(rows.length){const end=Math.max(...rows.map(r=>toMin(r.time)+r.duration_min)),prices=rows.map(r=>servicePrice(services.find(s=>s.id===r.service_id),r.staff_id));endSummary.textContent=`Termina alle ${minToT(end)}${can('cash.use')?' · '+(prices.some(p=>p===null)?'Prezzo da impostare':'Totale '+euro(prices.reduce((n,p)=>n+(p||0),0))):''}`;}
    else endSummary.textContent='Seleziona i servizi da eseguire.';
  }
  function chooseServices(){
    const selected=new Set(),list=h('div'),search=h('input',{type:'search',placeholder:'Cerca servizio o categoria…'});let applied=false;
    const add=button('Aggiungi selezionati (0)',async()=>{
      if(rows.length+selected.size>8)throw new Error('Massimo 8 servizi per appuntamento');
      const candidate=rows.slice();
      const preferredStaff=+when.inputs.staff_id.inp.value;
      for(const id of selected){
        const service=services.find(s=>s.id===id);
        const last=candidate.at(-1),start=last?toMin(last.time)+last.duration_min:toMin(when.inputs.time.inp.value);
        candidate.push({service_id:service.id,staff_id:pickStaffFor(service,preferredStaff),time:minToT(start),duration_min:service.duration_min});
      }
      validateWindow(candidate);rows=candidate;
      applied=true;renderRows();await m.close();
    },'btn primary');add.disabled=true;
    const group=s=>categories.find(c=>c.id===s.category_id)?.name||AUD[s.audience]||'Altri servizi';
    function draw(){
      const q=search.value.trim().toLocaleLowerCase('it-IT');list.replaceChildren();
      const next=rows.length?Math.max(...rows.map(r=>toMin(r.time)+r.duration_min)):toMin(when.inputs.time.inp.value);
      const selectedMinutes=[...selected].reduce((n,id)=>n+services.find(s=>s.id===id).duration_min,0);
      const filtered=services.filter(s=>s.active&&(!window||selected.has(s.id)||(s.duration_min+(s.buffer_min||0)<=toMin(window.end)-next-selectedMinutes&&servicePrice(s,+when.inputs.staff_id.inp.value)!==null))&&`${s.name} ${group(s)}`.toLocaleLowerCase('it-IT').includes(q))
        .sort((a,b)=>group(a).localeCompare(group(b),'it')||(a.sort||0)-(b.sort||0)||a.name.localeCompare(b.name,'it'));
      let previous;
      for(const s of filtered){const g=group(s);if(g!==previous){list.append(h('h3',{text:g}));previous=g;}
        list.append(h('label',{class:'check service-choice'},h('input',{type:'checkbox',checked:selected.has(s.id),onchange:e=>{
          if(e.target.checked)selected.add(s.id);else selected.delete(s.id);add.textContent=`Aggiungi selezionati (${selected.size})`;add.disabled=!selected.size;if(window)draw();}}),
          `${s.name} · ${dur(s.duration_min)}${can('cash.use')?' · '+servicePriceLabel(s,+when.inputs.staff_id.inp.value):''}`));}
      if(!filtered.length)list.append(h('p',{text:'Nessun servizio trovato'}));
    }
    search.addEventListener('input',draw);
    const m=modal({title:'Aggiungi servizi',body:[h('p',{class:'small muted',text:'Spunta tutti i servizi desiderati, anche cercandoli uno alla volta. La selezione resta memorizzata finché premi Aggiungi selezionati.'}),search,list],footer:[add],beforeClose:()=>applied||!selected.size||confirmDialog('Scartare i servizi selezionati?',{ok:'Scarta selezione',danger:true})});draw();
  }
  function editRow(index){
    const r=rows[index],f=form([{name:'service_id',label:'Servizio',type:'select',empty:false,options:services.filter(s=>s.active&&(!window||s.duration_min+(s.buffer_min||0)<=toMin(window.end)-toMin(r.time))).map(s=>[s.id,s.name]),required:true},
      {name:'time',label:'Inizio',type:'time',step:300,required:true},{name:'duration_min',label:'Durata in minuti',type:'number',min:5,max:720,step:5,required:true},
      {name:'staff_id',label:'Operatore',type:'select',empty:false,options:staff.map(s=>[s.id,s.name]),required:true}],r);
    const apply=button('Salva modifiche',async()=>{
      for(const {inp}of Object.values(f.inputs))if(!inp.reportValidity())return;
      const v=f.values(),changed={service_id:+v.service_id,time:v.time,duration_min:+v.duration_min,staff_id:+v.staff_id};
      validateWindow(rows.map((row,i)=>i===index?changed:row));rows[index]=changed;
      if(index===0){when.inputs.time.inp.value=v.time;when.inputs.time.inp.step=300;previousTime=v.time;}
      f.markClean();renderRows();await m.close();
    },'btn primary');apply.disabled=true;
    f.el.addEventListener('input',()=>{apply.disabled=!f.isDirty();});f.el.addEventListener('change',()=>{apply.disabled=!f.isDirty();});
    f.inputs.service_id.inp.addEventListener('change',()=>{f.inputs.duration_min.inp.value=services.find(s=>s.id===+f.inputs.service_id.inp.value).duration_min;});
    const m=modal({title:'Modifica servizio',body:f.el,footer:[apply],beforeClose:()=>!f.isDirty()||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true})});
  }
  when.el.addEventListener('change',e=>{
    if(e.target===when.inputs.time.inp){const delta=toMin(e.target.value)-toMin(previousTime);if(Number.isFinite(delta))rows.forEach(r=>{r.time=minToT(toMin(r.time)+delta);});previousTime=e.target.value;renderRows();}
    if(e.target===when.inputs.staff_id.inp)suggestions.replaceChildren();
    updateRepeat();
  });
  body.addEventListener('input',updateRepeat);
  function updateRepeat(){
    const v=when.snapshot(),w=+v.repeat,end=v.repeat_until;
    if(when.inputs.repeat_until)when.inputs.repeat_until.inp.min=v.date||'';
    let count=0,last=v.date;
    if(end&&v.date&&end>=v.date&&w){
      for(let d=addDays(v.date,7*w);d<=end;d=addDays(d,7*w)){count++;last=d;if(count>=52)break;}
    }
    repeatSummary.hidden=!end;
    repeatSummary.textContent=end&&v.date&&end>=v.date
      ?`Si ripete ogni ${w} ${w===1?'settimana':'settimane'} fino al ${longDate(last)} · ${count+1} appuntamenti al massimo (limite 52).`
      :'Seleziona la data finale inclusiva; vengono create solo le date che rispettano l’intervallo scelto.';
  }
  renderCustomer();renderRows();updateRepeat();initial=read();return panel;
}
