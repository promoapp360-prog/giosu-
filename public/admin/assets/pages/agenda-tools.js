import {h,icon,get,post,del,form,modal,button,confirmDialog,toast,can,today,addDays,weekday,longDate,localParts,fmtDateTime,fmtTime,dur,euro,fullName,STATUS,toMin,minToT} from '../lib.js';

export function miniCalendar({date,hours,specialOpenings,onDate}){
  const extraOpen=new Set((specialOpenings||[]).filter(x=>x&&x.date&&x.open&&x.close).map(x=>x.date));
  let month=date.slice(0,7)+'-01';const body=h('div'),title=h('strong');
  const previous=()=>{const d=new Date(month+'T12:00:00Z');d.setUTCMonth(d.getUTCMonth()-1);month=d.toISOString().slice(0,10);draw();};
  const next=()=>{const d=new Date(month+'T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);month=d.toISOString().slice(0,10);draw();};
  const root=h('details',{class:'mini-calendar card',open:innerWidth>1100},h('summary',{text:'Calendario mensile'}),
    h('div',{class:'row between'},button('‹',previous,'btn icon'),title,button('›',next,'btn icon')),body);
  function draw(){
    title.textContent=new Intl.DateTimeFormat('it-IT',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'T12:00:00Z'));
    const start=addDays(month,-((weekday(month)+6)%7)),week=addDays(date,-((weekday(date)+6)%7));
    body.className='mini-days';body.replaceChildren(...['L','M','M','G','V','S','D'].map(x=>h('span',{class:'small muted',text:x})));
    for(let i=0;i<42;i++){
      const day=addDays(start,i),closed=!(hours[weekday(day)]||[]).length&&!extraOpen.has(day);
      body.append(h('button',{class:`mini-day${day>=week&&day<=addDays(week,6)?' selected-week':''}${day===date?' selected-date':''}${day===today()?' is-today':''}${closed?' is-closed':''}${day.slice(0,7)!==month.slice(0,7)?' out':''}`,
        'aria-label':`${longDate(day)}${closed?', chiuso':''}`,'aria-current':day===today()?'date':null,onclick:()=>onDate(day),text:String(+day.slice(8))}));
    }
  }draw();return root;
}

export function appointmentHover(el,a){
  let panel,hideTimer,touchPointer=false;
  const remove=()=>{clearTimeout(hideTimer);panel?.remove();panel=null;el.removeAttribute('aria-describedby');};
  const keep=()=>clearTimeout(hideTimer);
  const hide=()=>{clearTimeout(hideTimer);hideTimer=setTimeout(()=>{
    if(panel?.matches(':hover,:focus-within')||el.matches(':hover,:focus'))return;
    remove();
  },120);};
  const note=(label,text)=>text?h('section',{class:'hover-note'},h('strong',{text:label}),h('p',{text})):null;
  function show(){
    remove();
    panel=h('section',{class:`appointment-hover st-${a.status}`,role:'tooltip',tabindex:'0',id:`hover-${a.id}-${a.staff_id}`},
      h('strong',{class:'hover-status',text:STATUS[a.status]?.[0]||a.status}),h('h3',{text:fullName(a)||'Occupato'}),
      a.is_new_customer?h('span',{class:'badge info',text:'N · Nuovo cliente'}):null,
      h('p',{text:`${longDate(localParts(a.starts_at).date)} · ${fmtTime(a.starts_at)}–${fmtTime(a.ends_at)}`}),
      h('p',{text:dur(Math.round((new Date(a.ends_at)-new Date(a.starts_at))/60000))}),
      h('p',{text:a.services.map(s=>s.name).join(', ')}),
      note('Note cliente · anche dal CSV',a.customer_profile_notes),
      note('Preferenze del cliente',a.customer_profile_preferences),
      note('Nota cliente per l’appuntamento',a.customer_notes),
      note('Note interne dell’appuntamento',a.internal_notes),
      can('cash.use')?h('p',{class:`badge ${a.is_paid?'ok':'warn'}`,text:a.is_paid?`Pagato · ${euro(a.paid_cents)}`:'Non pagato'}):null,
      a.source?h('p',{class:'small',text:`Fonte: ${{staff:'Gestionale (DIRECT)',online:'sito',marketplace:'Marketplace'}[a.source]||a.source}`}):null,
      a.source==='online'&&a.order_code?h('p',{class:'small',text:`Codice ordine: ${a.order_code}`}):null,
      a.source==='online'&&a.booking_code?h('p',{class:'small',text:`Codice prenotazione: ${a.booking_code}`}):null,
      a.booked_by?h('p',{class:'small',text:`Prenotato da ${a.booked_by}`}):null,
      a.created_at?h('p',{class:'small',text:`Prenotato il ${fmtDateTime(a.created_at)}`}):null);
    panel.addEventListener('mouseenter',keep);panel.addEventListener('mouseleave',hide);
    panel.addEventListener('focusin',keep);panel.addEventListener('focusout',hide);
    panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();remove();}});
    document.body.append(panel);const r=el.getBoundingClientRect(),height=panel.offsetHeight;
    panel.style.left=`${Math.max(8,Math.min(r.right+8,innerWidth-panel.offsetWidth-8))}px`;
    panel.style.top=`${Math.max(8,Math.min(r.top,innerHeight-height-8))}px`;el.setAttribute('aria-describedby',panel.id);
  }
  el.addEventListener('pointerenter',e=>{touchPointer=e.pointerType==='touch';});
  el.addEventListener('mouseenter',e=>{if(!touchPointer&&!e.sourceCapabilities?.firesTouchEvents)show();});el.addEventListener('mouseleave',hide);
  el.addEventListener('focus',()=>{if(el.matches(':focus-visible'))show();});el.addEventListener('blur',hide);el.addEventListener('pointerdown',remove);
  el.addEventListener('keydown',e=>{if(e.key==='Escape')remove();});
  window.addEventListener('resize',remove);
  return ()=>{window.removeEventListener('resize',remove);remove();};
}

export function blockDialog({date,staff,staffId,onSaved}){
  const f=form([{name:'kind',label:'Tipo',type:'select',empty:false,options:[['Pausa','Pausa'],['Ferie','Ferie'],['Uscita','Uscita'],['Pranzo','Pranzo'],['Riunione','Riunione'],['Tempo libero','Tempo libero'],['Personalizza','Personalizza']]},
    {name:'description',label:'Descrizione'},{name:'date',label:'Data',type:'date',required:true},
    {name:'time',label:'Inizio',type:'time',step:300,required:true},{name:'end_time',label:'Fine',type:'time',step:300,required:true},
    {name:'staff_id',label:'Operatore',type:'select',empty:false,options:staff.map(s=>[s.id,s.name]),required:true}],
    {kind:'Pausa',date,time:'09:00',end_time:'09:30',staff_id:staffId||staff[0]?.id});
  let done=false;
  const save=button('Crea blocco',async()=>{const v=f.values();
    await post('/api/admin/agenda/blocks',{description:`${v.kind}${v.description?': '+v.description:''}`,slots:[v]});
    done=true;await m.close();toast('Blocco creato','ok');await onSaved();
  },'btn primary');
  const m=modal({title:'Nuovo blocco',body:f.el,footer:[save],beforeClose:()=>done||!f.isDirty()||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true})});
}
// Motivi di fermo che si scelgono cliccando sul nome dell'operatore in agenda.
export const STAFF_BLOCK_REASONS=['Permesso','Pausa pranzo','Riunione','Appuntamento commerciale','Formazione','Recupero','Malattia','Altro salone'];
export function staffBlockMenu({date,staff,onSaved}){
  const m=modal({title:staff.name,size:'narrow',body:h('div',{class:'stack staff-block-menu'},
    STAFF_BLOCK_REASONS.map(reason=>button(reason,async()=>{await m.close();staffBlockDialog({date,staff,reason,onSaved});})))});
}
export function staffBlockDialog({date,staff,reason,onSaved}){
  const now=new Date(),hour=date===today()?Math.min(22,now.getHours()):9,pad=n=>String(n).padStart(2,'0');
  const f=form([{name:'time',label:'Dalle',type:'time',step:300,required:true},{name:'end_time',label:'Alle',type:'time',step:300,required:true},
    {name:'notes',label:'Eventuali note',type:'textarea'}],{time:`${pad(hour)}:00`,end_time:`${pad(hour+1)}:00`,notes:''});
  let done=false;
  const save=button('Salva',async()=>{const v=f.values();
    await post('/api/admin/agenda/blocks',{description:`${reason}${v.notes?': '+v.notes:''}`,slots:[{date,staff_id:staff.id,time:v.time,end_time:v.end_time}]});
    done=true;await m.close();toast(`${reason} salvato`,'ok');await onSaved();
  },'btn primary');
  const m=modal({title:`${reason} per ${staff.name} · ${longDate(date)}`,size:'narrow',body:f.el,footer:[save],beforeClose:()=>done||!f.isDirty()||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true})});
}
export async function viewBlock(ab,onSaved){
  const m=modal({title:ab.is_agenda_block?'Blocco operatore':'Assenza / chiusura',body:h('div',{class:'stack'},h('strong',{text:ab.reason||ab.kind}),h('p',{text:`${fmtDateTime(ab.starts_at)} → ${fmtDateTime(ab.ends_at)}`})),
    footer:ab.is_agenda_block&&(can('agenda.edit')||can('agenda.own'))?[button('Rimuovi blocco',async()=>{
      if(!await confirmDialog('Rimuovere questo blocco e rendere nuovamente disponibile la fascia?',{ok:'Rimuovi blocco',danger:true}))return;
      await del(`/api/admin/agenda/blocks/${ab.id}`);await m.close();toast('Blocco rimosso','ok');await onSaved();
    },'btn danger')]:[]});
}

export function multiBlocks({mount,getGeometry,ppm,onSaved}){
  let active=false,slots=[],description='',saving=false;
  function draw(){
    mount.replaceChildren();
    document.querySelectorAll('.block-selected').forEach(el=>el.remove());
    const geom=getGeometry();geom?.colEls.forEach(({el})=>el.classList.toggle('blocks-selecting',active));
    if(!active)return;
    const input=h('input',{placeholder:'Descrizione dei blocchi',value:description,'aria-label':'Descrizione dei blocchi',oninput:e=>{description=e.target.value;}});
    mount.append(h('div',{class:'placement-bar stack'},h('strong',{text:'Blocchi multipli: trascina sulle fasce libere, poi premi Fatto.'}),input,
      h('div',{class:'row'},button(`Fatto (${slots.length})`,async()=>{
        if(!slots.length)throw new Error('Seleziona almeno una fascia');
        saving=true;try{await post('/api/admin/agenda/blocks',{description,slots});active=false;slots=[];draw();toast('Blocchi creati','ok');await onSaved();}finally{saving=false;}
      },'btn primary'),button('Annulla',async()=>{if(!slots.length||await confirmDialog('Scartare le fasce selezionate?',{ok:'Scarta fasce',danger:true})){active=false;slots=[];draw();}})),
      slots.map((s,i)=>h('div',{class:'row between small'},h('span',{text:`${s.date} · ${s.time}–${s.end_time}`}),button('Rimuovi fascia',()=>{slots.splice(i,1);draw();},'btn sm')))));
    if(!geom)return;
    for(const slot of slots)for(const {el,c}of geom.colEls)if(c.date===slot.date&&c.staffId===slot.staff_id){
      const node=h('div',{class:'block-selected',style:{top:`${(toMin(slot.time)-geom.minS)*ppm}px`,height:`${(toMin(slot.end_time)-toMin(slot.time))*ppm}px`}});el.append(node);
    }
  }
  function bind(col,c){
    col.addEventListener('pointerdown',ev=>{
      if(!active||saving||ev.button!==0||!c.staffId||ev.target.closest('.appt,.absence'))return;
      ev.preventDefault();col.setPointerCapture(ev.pointerId);
      const geom=getGeometry(),rect=col.getBoundingClientRect();
      const minute=y=>Math.max(geom.minS,Math.min(1435,Math.floor(((y-rect.top)/ppm+geom.minS)/15)*15));
      const from=minute(ev.clientY);let to=from+15;
      const ghost=h('div',{class:'block-selected'});col.append(ghost);
      const update=()=>{ghost.style.top=`${(Math.min(from,to-15)-geom.minS)*ppm}px`;ghost.style.height=`${(Math.max(from+15,to)-Math.min(from,to-15))*ppm}px`;};update();
      const move=e=>{to=minute(e.clientY)+15;update();};
      const finish=e=>{
        col.removeEventListener('pointermove',move);col.removeEventListener('pointerup',finish);col.removeEventListener('pointercancel',finish);ghost.remove();
        if(e.type!=='pointercancel'){slots.push({date:c.date,staff_id:c.staffId,time:minToT(Math.min(from,to-15)),end_time:minToT(Math.max(from+15,to))});draw();}
      };
      col.addEventListener('pointermove',move);col.addEventListener('pointerup',finish);col.addEventListener('pointercancel',finish);
    });
  }
  return {get active(){return active;},start:()=>{active=true;slots=[];description='';draw();},bind,render:draw,
    canLeave:()=>!active||(!slots.length&&!description)||confirmDialog('Scartare i blocchi multipli non salvati?',{ok:'Scarta fasce',danger:true}),
    destroy:()=>{active=false;slots=[];draw();}};
}
