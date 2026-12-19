import {h,get,post,put,patch,can,state,euro,dur,fullName,fmtDateTime,fmtTime,longDate,localParts,today,addDays,
  statusBadge,modal,form,button,confirmDialog,toast,toastErr,cached,icon} from '../lib.js';
import {openCheckout} from './cash.js';
import {quoteSection} from './financial-controls.js';

export async function appointmentPanel(id,{focusItemId=null,onChange,onPlace}={}){
  const [appt,allServices,allStaff]=await Promise.all([
    get(`/api/admin/appointments/${id}`),
    cached('services','/api/admin/r/services?active=1').catch(()=>[]),
    cached('staff','/api/admin/staff').catch(()=>[]),
  ]);
  let a=appt,draft='',closed=false,contactDirty=false,contactDraft=null;
  const locations=await cached('locations','/api/admin/r/locations').catch(()=>[]);
  // Promemoria via WhatsApp: apre la chat con il cliente e il messaggio già scritto; l'invio lo fa il salone.
  function whatsappLink(){
    const num=String(a.phone||'').replace(/[^\d]/g,'').replace(/^00/,'');
    if(num.length<8)return null;
    const loc=(Array.isArray(locations)?locations:[]).find(l=>l.id===a.location_id);
    const sede=loc?String(loc.name||'').split(/\s+[–-]\s+/).pop():'';
    const brand=state.tenant?.name||(loc?String(loc.name||'').split(/\s+[–-]\s+/)[0]:'il salone');
    const servizi=(a.services||[]).map(s=>s.name).filter((n,i,l)=>l.indexOf(n)===i).join(', ');
    const text=`Ciao ${a.first_name||''}, ti ricordiamo l'appuntamento da ${brand}${sede?' a '+sede:''} ${longDate(localParts(a.starts_at).date).replace(/ \d{4}$/,"")} alle ${fmtTime(a.starts_at)}${servizi?' per '+servizi:''}. Se non puoi venire avvisaci, grazie! A presto`;
    return `https://wa.me/${num.length<=10?'39'+num:num}?text=${encodeURIComponent(text.replace(/\s+/g,' ').trim())}`;
  }
  const body=h('div',{class:'stack appointment-panel'}),footer=h('div',{class:'row'});
  const m=modal({title:'Dettaglio appuntamento',size:'side-drawer',body,footer:[footer],
    beforeClose:()=>!draft.trim()&&!contactDirty||confirmDialog('Ci sono modifiche non salvate. Vuoi uscire senza salvarle?',{ok:'Esci senza salvare'}),
    onClose:()=>{closed=true;}});
  async function refresh(){a=await get(`/api/admin/appointments/${id}`);if(!closed)render();await onChange?.();}
  async function sendCustomerCode(){
    const status=await get('/api/customer/me');
    const f=form([{name:'email',label:'Email del cliente che deve gestire questo appuntamento',type:'email',required:true},
      {name:'confirm_recipient',label:'Se l’indirizzo è cambiato, revoca tutti gli accessi e i vecchi link precedenti',type:'checkbox'}],{email:a.email||''});
    const send=button('Invia codice al cliente',async()=>{
      const result=await post(`/api/admin/appointments/${id}/customer-code`,f.values());
      await d.close();toast(`${result.message} Riferimento: ${result.reference}`,'ok');
    },'btn primary');
    send.disabled=!status.email_ready;
    const d=modal({title:'Accesso riservato del cliente',body:h('div',{class:'stack'},
      h('p',{text:'Il destinatario riceverà un codice monouso per questo appuntamento. Non avrà accesso a note interne o amministrazione. Verifica con attenzione l’indirizzo.'}),
      !status.email_ready?h('p',{class:'alert warn',text:'Gmail non è ancora collegato: nessuna email verrà inviata finché non sarà configurato.'}):null,f.el),footer:[send]});
  }
  const editable=()=>!a.shared_readonly&&(can('agenda.edit')||(can('agenda.own')&&state.me.staff_id===a.staff_id));
  const mutable=()=>!['completato','assente','cancellato'].includes(a.status);
  async function place(mode){if(await m.close())onPlace?.(a,mode);}
  async function checkout(saleId){
    if(!await m.close())return;
    const s=saleId?{id:saleId}:await post('/api/admin/sales',{appointment_id:id});
    await openCheckout(s.id,{onChange});
  }
  function summary(){
    return h('div',{class:'stack'},h('strong',{text:fullName(a)||'Appuntamento'}),
      h('div',{text:`${longDate(localParts(a.starts_at).date)} · ${fmtTime(a.starts_at)}–${fmtTime(a.ends_at)} · ${a.staff_name}`}),
      h('div',{text:a.services.map(s=>s.name).join(', ')}),
      can('cash.use')?h('div',{text:`Servizi ${euro(a.total_cents)} · ${a.is_paid?'Pagato':'Non pagato'} · incasso netto ${euro(a.paid_cents)}`}):null);
  }
  function setStatus(status){
    return post(`/api/admin/appointments/${id}/status`,{status,version:a.version}).then(async r=>{toast('Stato aggiornato','ok');if(r.email_warning)toast(r.email_warning,'warn');await refresh();});
  }
  function absent(){
    const save=button('Conferma cliente non presentato',async()=>{
      await setStatus('assente');dialog.close();
    },'btn danger');
    const dialog=modal({title:'Cliente non presentato',body:h('div',{class:'stack'},summary(),
      h('div',{class:'alert warn',text:'Una volta segnato come non presentato non si può annullare'}),
      h('p',{class:'small muted',text:'Resta possibile aggiungere note. Un rimborso totale autorizzato è l’unica eccezione e riporta l’appuntamento a Confermato e Non pagato.'})),footer:[save]});
  }
  function cancel(){
    const scope=h('select',{'aria-label':'Appuntamenti da annullare'},h('option',{value:'one'},'Solo questo appuntamento'),
      a.recurrence_group?h('option',{value:'future'},'Questo e i successivi della serie'):null);
    const reason=h('textarea',{rows:2,maxlength:300,'aria-label':'Motivo annullamento'});
    const save=button('Annulla appuntamento',async()=>{
      const r=await post(`/api/admin/appointments/${id}/status`,{status:'cancellato',version:a.version,scope:scope.value,reason:reason.value});
      dialog.close();draft='';await m.close();await onChange?.();
      toast(r.cancelled_count?`Annullati ${r.cancelled_count} appuntamenti`:'Appuntamento annullato','ok');
      if(r.email_warning)toast(r.email_warning,'warn');
    },'btn danger');
    const dialog=modal({title:'Annulla appuntamento',body:h('div',{class:'stack'},summary(),scope,
      h('label',{class:'field'},h('span',{text:'Motivo (facoltativo)'}),reason),
      can('cash.use')&&!a.email?h('div',{class:'alert warn small',text:'Nessuna email in scheda: l’appuntamento sarà annullato senza poter avvisare automaticamente il cliente.'}):null,
      h('h3',{text:'Cosa succederà dopo'}),h('p',{text:'L’orario tornerà disponibile e il cliente riceverà automaticamente l’email di annullamento (se presente in scheda). L’appuntamento scomparirà dalla griglia ma resterà nello storico del cliente e nei report. Non vengono applicate penali o inviati rimborsi automatici.'})),
      footer:[button('Riprogramma invece di annullare',async()=>{await dialog.close();await place('move');}),save]});
  }
  function contacts(){
    const f=form([{name:'first_name',label:'Nome',required:true},{name:'last_name',label:'Cognome'},
      {name:'phone',label:'Telefono',type:'tel'},{name:'email',label:'Email',type:'email'}],contactDraft||a);
    f.el.addEventListener('input',()=>{contactDirty=true;contactDraft=Object.fromEntries(Object.entries(f.inputs).map(([key,v])=>[key,v.inp.value]));});
    const save=button('Salva contatti',async()=>{await put(`/api/admin/appointments/${id}/customer`,{...f.values(),version:a.version});contactDirty=false;contactDraft=null;await refresh();toast('Contatti aggiornati','ok');},'btn primary');
    const cancelEdit=button('Annulla modifiche',async()=>{if(contactDirty&&!await confirmDialog('Scartare le modifiche ai contatti?'))return;contactDirty=false;contactDraft=null;body.querySelector('.contact-editor').replaceChildren();});
    body.querySelector('.contact-editor').replaceChildren(f.el,h('div',{class:'row'},cancelEdit,save));
  }
  async function addService(){
    const services=await get('/api/admin/r/services?active=1');
    const f=form([{name:'service_id',label:'Prossimo servizio',type:'select',required:true,empty:false,
      options:services.map(s=>[s.id,`${s.name}${can('cash.use')?' · '+euro(s.price_cents):''}`])}]);
    const save=button('Aggiungi servizio',async()=>{await post(`/api/admin/appointments/${id}/services`,{...f.values(),version:a.version});dialog.close();await refresh();toast('Servizio aggiunto','ok');},'btn primary');
    const dialog=modal({title:'Aggiungi prossimo servizio',body:h('div',{class:'stack'},h('p',{text:`Inizio alle ${fmtTime(a.ends_at)}, con ${a.staff_name}. Posa, riordino e sovrapposizioni vengono ricontrollati.`}),f.el),footer:[save]});
  }
  function editDuration(){
    const start=+new Date(a.starts_at),others=a.services.filter((_,i)=>i<a.services.length-1);
    const min=Math.max(5,...others.map(s=>Math.floor((+new Date(s.ends_at)-start)/60000)+5));
    const current=Math.round((+new Date(a.ends_at)-start)/60000);
    const fields=[{name:'duration_min',label:'Durata totale in minuti',type:'number',min,max:720,step:5,required:true,
      hint:'La modifica si applica all’ultimo servizio; i tempi di posa e gli altri appuntamenti restano protetti.'},
      ...(can('agenda.edit')?[{name:'force_outside_hours',label:'Consenti fuori turno',type:'checkbox'}]:[])];
    const f=form(fields,{duration_min:current});
    const note=h('p',{class:'alert warn small',text:'Consente solo di mantenere o estendere l’appuntamento fuori turno. Ferie, pause, blocchi e appuntamenti esistenti restano protetti.',hidden:true});
    if(f.inputs.force_outside_hours){
      f.el.append(note);
      f.inputs.force_outside_hours.inp.addEventListener('change',e=>{note.hidden=!e.target.checked;});
    }
    const save=button('Salva durata',async()=>{
      const v=f.values();
      if(v.force_outside_hours&&!await confirmDialog('Confermi la modifica della durata fuori turno? Le sovrapposizioni restano vietate.',{ok:'Conferma fuori turno'}))return;
      const r=await patch(`/api/admin/appointments/${id}`,{duration_min:+v.duration_min,force_outside_hours:!!v.force_outside_hours,version:a.version});
      dialog.close();await refresh();toast('Durata aggiornata','ok');if(r.email_warning)toast(r.email_warning,'warn');
    },'btn primary');
    const dialog=modal({title:'Modifica durata',body:h('div',{class:'stack'},h('p',{text:`Da ${fmtTime(a.starts_at)} a ${fmtTime(a.ends_at)} · ${a.services.length} ${a.services.length===1?'servizio':'servizi'}.`}),f.el),footer:[button('Annulla',()=>dialog.close()),save]});
  }
  function editServiceItem(item){
    const curDur=Math.max(5,Math.round((new Date(item.ends_at)-new Date(item.starts_at))/60000));
    const curTime=localParts(item.starts_at).time;
    const fields=[
      {name:'time',label:'Inizio servizio',type:'time',required:true},
      {name:'duration_min',label:'Durata servizio (min)',type:'number',min:5,max:720,step:5,required:true},
      ...(can('agenda.edit')?[{name:'staff_id',label:'Operatore',type:'select',empty:false,options:allStaff.filter(st=>st.active).map(st=>[st.id,st.name]),required:true}]:[]),
      ...(can('agenda.edit')?[{name:'force_outside_hours',label:'Consenti fuori turno',type:'checkbox'}]:[]),
    ];
    const f=form(fields,{time:curTime,duration_min:curDur,staff_id:item.staff_id||a.staff_id,force_outside_hours:false});
    const save=button('Salva servizio',async()=>{
      const v=f.values();
      if(Number(String(v.time).split(':')[1])%5)throw new Error('Scegli un orario a intervalli di 5 minuti');
      await patch(`/api/admin/appointments/${id}/services/${item.id}`,{
        duration_min:+v.duration_min,
        ...(v.time!==curTime?{time:v.time}:{}),
        ...(v.staff_id?{staff_id:+v.staff_id}:{}),
        force_outside_hours:!!v.force_outside_hours,
        version:a.version,
      });
      dialog.close();await refresh();toast('Servizio aggiornato','ok');
    },'btn primary');
    const dialog=modal({title:`Modifica · ${item.name}`,size:'narrow',body:h('div',{class:'stack'},
      h('p',{class:'small muted',text:`Orario attuale: ${fmtTime(item.starts_at)}–${fmtTime(item.ends_at)} · ${item.staff_name||a.staff_name}`}),f.el),
      footer:[button('Annulla',()=>dialog.close()),save]});
  }
  // Durata accanto a ogni servizio, modificabile al volo (passi di 5 minuti) senza aprire altre finestre.
  function durationSelect(item,current){
    const values=[];for(let m=5;m<=240;m+=5)values.push(m);
    if(!values.includes(current))values.push(current);
    values.sort((x,y)=>x-y);
    const select=h('select',{class:'service-duration-select','aria-label':`Durata di ${item.name}`,title:'Cambia la durata di questo servizio'},
      values.map(m=>h('option',{value:String(m),text:dur(m),...(m===current?{selected:'selected'}:{})})));
    select.value=String(current);
    select.addEventListener('change',async()=>{
      select.disabled=true;
      try{
        await patch(`/api/admin/appointments/${id}/services/${item.id}`,{duration_min:+select.value,version:a.version});
        await refresh();toast(`${item.name}: ${dur(+select.value)}`,'ok');
      }catch(e){select.value=String(current);select.disabled=false;toastErr(e);}
    });
    return select;
  }
  async function quickAddService(serviceId){
    await post(`/api/admin/appointments/${id}/services`,{service_id:serviceId,version:a.version});
    await refresh();toast('Servizio aggiunto','ok');
  }
  async function splitItem(item){
    if(!await confirmDialog(`Dividere “${item.name}” in un appuntamento separato?`,{ok:'Taglia / dividi'}))return;
    const r=await post(`/api/admin/appointments/${id}/services/${item.id}/split`,{version:a.version});
    await refresh();toast(`Servizio separato nell’appuntamento #${r.created.id}`,'ok');
  }
  function render(){
    const own=editable(),active=mutable(),departed=!!a.customer_departed_at,lp=localParts(a.starts_at),financial=can('cash.use');
    const sourceBadge=h('span',{class:`badge ${a.source==='online'?'err':'info'}`,text:a.source==='online'?'SITO / ONLINE':'DIRECT (Salone)'});
    body.replaceChildren(...[h('div',{class:'row between'},h('h2',{text:(fullName(a)||'Occupato').toUpperCase()}),h('div',{class:'row',style:{gap:'6px'}},sourceBadge,statusBadge(a.status))),
      h('p',{class:'muted',text:`${longDate(lp.date)} · ${lp.time}–${fmtTime(a.ends_at)} · ${a.staff_name}`}),
      a.is_blacklist?h('div',{class:'alert err',text:`Cliente in blacklist${a.blacklist_reason?': '+a.blacklist_reason:''}`}):null,
      (a.order_code||a.booking_code||a.fee_percent!=null)?h('div',{class:'row small muted',style:{gap:'12px',flexWrap:'wrap'}},
        a.order_code?h('span',{text:`Codice ordine: ${a.order_code}`}):null,
        a.booking_code?h('span',{text:`Codice prenotazione: ${a.booking_code}`}):null,
        a.fee_percent!=null?h('span',{text:`Fee: ${a.fee_percent}%`}):null):null].filter(Boolean));
    footer.replaceChildren();
    if(state.me.role==='base')return;
    // Come su B-Vanity: pulsante verde ben visibile per mandare il promemoria su WhatsApp
    if(whatsappLink())body.append(h('a',{href:whatsappLink(),target:'_blank',rel:'noopener',class:'btn wa-reminder','aria-label':'Invia promemoria su WhatsApp'},icon('whatsapp'),'Invia promemoria WhatsApp'));
    body.append(h('section',{class:'stack'},h('div',{class:'row between'},h('h3',{text:'Cliente'}),active&&can('clients.edit')&&a.customer_id?button('Modifica contatti',contacts,'btn sm'):null),
      h('div',{class:'row'},a.phone?h('a',{href:`tel:${a.phone}`,class:'btn sm'},a.phone):h('span',{class:'muted',text:'Telefono mancante'}),
        financial&&a.email?h('a',{href:`mailto:${a.email}`,class:'btn sm'},a.email):null,
        a.customer_id&&can('clients.view')?h('a',{href:`#/clienti/${a.customer_id}`,class:'btn sm',onclick:async e=>{e.preventDefault();if(await m.close())location.hash=`#/clienti/${a.customer_id}`;}},'Scheda cliente'):null,
        can('agenda.edit')?button('Invia accesso cliente',sendCustomerCode,'btn sm'):null),
      financial&&(!a.phone||!a.email)?h('div',{class:'alert warn',text:`Contatti mancanti: ${[!a.phone?'telefono':null,!a.email?'email':null].filter(Boolean).join(' e ')}. I relativi promemoria non possono essere recapitati.`}):null,h('div',{class:'contact-editor stack'})));
    if(a.customer_profile_preferences)body.append(h('section',{class:'note-paper'},h('strong',{text:'Preferenze da rispettare'}),h('p',{style:{whiteSpace:'pre-wrap'},text:a.customer_profile_preferences})));
    if(a.customer_profile_notes)body.append(h('section',{class:'note-paper'},h('strong',{text:'Note importanti per il team'}),h('p',{style:{whiteSpace:'pre-wrap'},text:a.customer_profile_notes})));
    if(a.customer_notes)body.append(h('div',{class:'alert',text:`Nota cliente per questo appuntamento: ${a.customer_notes}`}));
    if(a.internal_notes)body.append(h('section',{class:'note-paper'},h('h3',{text:'Note interne dell’appuntamento'}),h('p',{style:{whiteSpace:'pre-wrap'},text:a.internal_notes})));
    if(a.customer_departed_at)body.append(h('div',{class:'alert ok',text:`Uscita registrata il ${fmtDateTime(a.customer_departed_at)}. L’appuntamento resta separato dal checkout.`}));
    const tech=h('div',{class:'stack'});
    if(a.customer_id&&can('clients.view'))get(`/api/admin/customers/${a.customer_id}`).then(d=>{
      if(closed)return;const notes=d.notes;
      if(notes.length)tech.replaceChildren(h('h3',{text:'Note e schede tecniche già presenti'}),...notes.map(n=>h('div',{class:'note-paper'},h('small',{text:`${n.kind} · ${fmtDateTime(n.created_at)}`}),h('p',{style:{whiteSpace:'pre-wrap'},text:n.body}))));
    }).catch(toastErr);
    body.append(tech);
    const quickButtons=[];
    if(own&&active&&!departed&&allServices.length){
      const presentIds=new Set(a.services.map(s=>s.service_id));
      const mandIds=new Set();
      for(const item of a.services){
        const catS=allServices.find(x=>x.id===item.service_id);
        for(const mid of (catS?.mandatory_service_ids||[]))if(!presentIds.has(mid))mandIds.add(mid);
      }
      const picks=[
        ...allServices.filter(x=>mandIds.has(x.id)),
        ...allServices.filter(x=>x.quick_pick&&!mandIds.has(x.id)),
      ].slice(0,8);
      for(const svc of picks){
        quickButtons.push(button(`+ ${svc.short_name||svc.name}`,()=>quickAddService(svc.id),'btn sm'));
      }
    }
    body.append(h('section',{class:'stack'},h('h3',{text:'Servizi'}),
      a.services.map(s=>{
        const itemDur=Math.round((new Date(s.ends_at)-new Date(s.starts_at))/60000);
        const focused=focusItemId&&s.id===focusItemId;
        return h('div',{class:'service-detail stack',style:focused?{outline:'2px solid var(--accent)',borderRadius:'8px',padding:'8px'}:null},
          h('div',{class:'row between'},
            h('div',{class:'row',style:{gap:'8px',alignItems:'center'}},
              s.color?h('span',{class:'dot',style:{background:s.color,width:'10px',height:'10px'}}):null,
              h('strong',{text:s.name}),
              own&&active&&!departed?durationSelect(s,itemDur):null),
            financial?h('strong',{text:euro(s.price_cents)}):null),
          h('div',{class:'small muted',text:`${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)} · ${dur(itemDur)}${s.processing_min?` (posa ${s.processing_min}')`:''}${s.buffer_min?` · pulizia ${s.buffer_min}'`:''} · ${s.staff_name||a.staff_name}`}),
          own&&active&&!departed?h('div',{class:'row',style:{gap:'6px'}},
            button('Modifica orario / durata / operatore',()=>editServiceItem(s),'btn sm'),
            a.services.length>1?button('Taglia (dividi)',()=>splitItem(s),'btn sm ghost'):null):null);
      }),
      quickButtons.length?h('div',{class:'stack'},h('span',{class:'small muted',text:'Scelta veloce (aggiungi subito):'}),h('div',{class:'row',style:{flexWrap:'wrap',gap:'6px'}},quickButtons)):null,
      financial?h('div',{class:'row between'},h('strong',{text:'Totale servizi'}),h('strong',{text:euro(a.total_cents)})):null,
      financial?h('div',{class:'row between'},h('span',{class:`badge ${a.is_paid?'ok':'warn'}`,text:a.is_paid?'Pagato':'Non pagato'}),h('span',{text:`Incasso netto ${euro(a.paid_cents)}`})):null,
      financial&&a.refunded_cents?h('p',{class:'alert',text:`Rimborsi registrati: ${euro(a.refunded_cents)}`}):null,
      h('p',{class:'small muted',text:`Fonte: ${a.source==='online'?'Prenotazione online':'Inserita dal salone'} · Registrato il ${fmtDateTime(a.created_at)} da ${a.booked_by||'staff'}`})));
    if(own){
      const note=h('textarea',{rows:3,maxlength:2000,placeholder:'Aggiungi una nuova nota…','aria-label':'Nuova nota appuntamento'});note.value=draft;note.addEventListener('input',()=>{draft=note.value;});
      body.append(h('section',{class:'stack'},h('h3',{text:'Aggiungi nota'}),note,button('Salva nuova nota',async()=>{
        await post(`/api/admin/appointments/${id}/notes`,{text:draft,version:a.version});draft='';await refresh();toast('Nota aggiunta','ok');
      },'btn')));
    }
    if(own&&active&&!departed){
      body.append(h('div',{class:'row'},...['confermato','arrivato','in_lavorazione'].filter(s=>s!==a.status).map(s=>button(
        {confermato:'Conferma',arrivato:'Arrivato',in_lavorazione:'In lavorazione'}[s],()=>setStatus(s),'btn sm'))));
      footer.append(button('Riprogramma',()=>place('move')),button('Riprenota',()=>place('copy')),button('Modifica durata',editDuration),
        button('Aggiungi prossimo servizio',addService),button('Cancella',cancel,'btn danger'));
      if(lp.date<=today())footer.append(button('Non presentato',absent,'btn danger'));
    }
    if(own&&active&&!departed&&['arrivato','in_lavorazione'].includes(a.status)&&lp.date===today()&&+new Date(a.starts_at)<=Date.now())
      footer.append(button('Registra uscita',async()=>{
        if(!await confirmDialog('Segna che la cliente è uscita? L’appuntamento resterà aperto e la cassa non verrà chiusa: il checkout va completato separatamente.',{ok:'Registra uscita'}))return;
        const result=await post(`/api/admin/appointments/${id}/departure`,{});
        await refresh();window.dispatchEvent(new Event('pa:appointments'));
        toast(result.departure_already_recorded?'Uscita già registrata':'Uscita registrata. Completa il checkout separatamente.','ok');
      },'btn'));
    if(own&&active&&financial&&lp.date<=addDays(today(),1))footer.append(button('Completa / checkout',()=>checkout(),'btn primary'));
    if(financial){
      const transactions=h('section',{class:'stack'},h('h3',{text:'Transazioni'}));
      if(!a.transactions.length)transactions.append(h('p',{class:'small muted',text:'Nessuna transazione chiusa.'}));
      for(const s of a.transactions)transactions.append(h('div',{class:'transaction-card stack'},
        h('strong',{text:`Conto #${s.id} · ${fmtDateTime(s.closed_at)} · ${s.service_count} servizi`}),
        h('div',{text:`Totale ${euro(s.total_cents)}${s.refunded_cents?' · rimborsato '+euro(s.refunded_cents):''}`}),
        button('Dettaglio / rimborso',()=>checkout(s.id),'btn sm')));
      body.append(transactions,quoteSection(a));
    }
    if(contactDraft&&active&&can('clients.edit'))contacts();
  }
  render();return m;
}
