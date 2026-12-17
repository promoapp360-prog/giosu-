import {h,can,post,patch,modal,form,button,fullName,localParts,fmtTime,longDate,today,toast,toastErr} from '../lib.js';

export function createPlacement({mount,getGeometry,getStaff,onSaved,ppm=1.3}){
  let active=null,ghost=null;
  function stop(){active=null;ghost?.remove();ghost=null;mount.replaceChildren();}
  function target(e){
    const g=getGeometry();if(!g)return null;
    const col=g.colEls.find(x=>{const r=x.el.getBoundingClientRect();return e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;});
    if(!col)return null;
    const r=col.el.getBoundingClientRect(),minutes=Math.max(0,Math.min(1435,g.minS+Math.round((e.clientY-r.top)/ppm/5)*5));
    return {date:col.c.date,time:`${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`,staff_id:col.c.staffId||active?.a.staff_id,rect:r,minutes};
  }
  function track(e){
    if(!active)return;const t=target(e);
    if(!t){if(ghost)ghost.hidden=true;return;}
    ghost.hidden=false;
    Object.assign(ghost.style,{left:`${t.rect.left+3}px`,top:`${t.rect.top+(t.minutes-getGeometry().minS)*ppm}px`,width:`${t.rect.width-6}px`});
    ghost.textContent=`${t.time} · ${fullName(active.a)} · ${active.mode==='copy'?'Copia':'Riprogramma'}`;
  }
  async function confirm(a,mode,t){
    if(mode==='copy'){
      const r=await post(`/api/admin/appointments/${a.id}/rebook`,{date:t.date,time:t.time,staff_id:+t.staff_id,version:a.version,force_outside_hours:!!t.force_outside_hours});
      stop();await onSaved(t.date);toast(`Nuova prenotazione creata: ${longDate(t.date)} · ${t.time}`,'ok');
      if(r.email_warning)toast(r.email_warning,'warn');
      return;
    }
    const old=localParts(a.starts_at),staff=getStaff().find(s=>s.id===+t.staff_id);
    const body=h('div',{class:'stack'},h('strong',{text:fullName(a)}),
      h('p',{text:`${mode==='copy'?'Appuntamento originale':'Da'}: ${longDate(old.date)} · ${old.time}–${fmtTime(a.ends_at)} · ${a.staff_name}`}),
      h('p',{text:`${mode==='copy'?'Nuova prenotazione':'A'}: ${longDate(t.date)} · ${t.time} · ${staff?.name||a.staff_name}`}),
      h('p',{class:'small muted',text:mode==='copy'?'Viene creato un nuovo appuntamento confermato con email automatica al cliente (se presente), senza copiare pagamenti, token o stato finale. L’originale resta invariato.':'L’appuntamento viene spostato solo dopo la conferma, con avviso email automatico al cliente (se presente). Ferie, permessi e blocchi vengono ricontrollati.'}),
      can('cash.use')&&!a.email?h('p',{class:'alert warn small',text:'Nessuna email in scheda: l’operazione verrà salvata senza poter inviare l’avviso al cliente.'}):null,
      t.force_outside_hours?h('p',{class:'alert warn',text:'Conferma fuori turno attiva: ferie, permessi e blocchi restano comunque protetti.'}):null);
    const save=button(mode==='copy'?'Conferma nuova prenotazione':'Conferma spostamento',async()=>{
       const payload={date:t.date,time:t.time,staff_id:+t.staff_id,version:a.version,force_outside_hours:!!t.force_outside_hours};
      const r=mode==='copy'?await post(`/api/admin/appointments/${a.id}/rebook`,payload):await patch(`/api/admin/appointments/${a.id}`,payload);
      dialog.close();stop();await onSaved(t.date);toast(mode==='copy'?'Nuova prenotazione creata':'Appuntamento riprogrammato','ok');
      if(r.email_warning)toast(r.email_warning,'warn');
    },'btn primary');
    const dialog=modal({title:mode==='copy'?'Conferma riprenotazione':'Conferma riprogrammazione',body,footer:[button('Annulla',()=>dialog.close()),save]});
  }
  function chooseForm(){
    const lp=localParts(active.a.starts_at),a=active.a,mode=active.mode;
    const f=form([{name:'date',label:'Data',type:'date',required:true},{name:'time',label:'Orario',type:'time',required:true},
      {name:'staff_id',label:'Operatore',type:'select',empty:false,options:getStaff().map(s=>[s.id,s.name])},
      ...(can('agenda.edit')?[{name:'force_outside_hours',label:'Consenti fuori turno',type:'checkbox'}]:[])],
      {date:lp.date<today()?today():lp.date,time:lp.time,staff_id:a.staff_id});
    if(f.inputs.force_outside_hours){
      const note=h('p',{class:'alert warn small',text:'Usa questa opzione solo fuori dall’orario del salone o dal turno. Ferie, permessi e blocchi restano protetti.'});
      f.el.append(note);
      f.inputs.force_outside_hours.inp.addEventListener('change',e=>{note.hidden=!e.target.checked;});
      note.hidden=true;
    }
    const dialog=modal({title:'Scegli data e orario',body:f.el,footer:[button('Continua',async()=>{
      const v=f.values();if(Number(v.time.split(':')[1])%5)throw new Error('Scegli un orario a intervalli di 5 minuti');
      dialog.close();await confirm(a,mode,v);
    },'btn primary')]});
  }
  document.addEventListener('pointermove',track);
  return {
    get active(){return active;},
    start(a,mode){
      stop();active={a,mode};ghost=h('div',{class:'placement-ghost',hidden:true,'aria-hidden':'true',style:{height:`${Math.max(35,(new Date(a.ends_at)-new Date(a.starts_at))/60000*ppm)}px`}});
      document.body.append(ghost);
      mount.append(h('div',{class:'placement-bar',role:'status'},
        h('strong',{text:`${mode==='copy'?'Riprenota':'Riprogramma'} ${fullName(a)}`}),
        h('span',{text:'Scegli un punto dell’agenda (scatti di 5 minuti). Puoi cambiare giorno o settimana.'}),
        h('div',{class:'row'},button('Scegli data / orario',chooseForm),button('Annulla',stop))));
    },
    choose(e){if(!active)return;const t=target(e);if(t)confirm(active.a,active.mode,t).catch(toastErr);},
    confirm,stop,destroy(){stop();document.removeEventListener('pointermove',track);},
  };
}
