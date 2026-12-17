import {h,get,put,form,button,can,state,toast,pref,confirmDialog} from '../lib.js';
const DAYS=['Domenica','Lunedì','Martedì','Mercoledì','Giovedì','Venerdì','Sabato'];
export default async function({content,actions}){
  if(!can('settings.manage'))throw new Error('Configurazione riservata al Proprietario');
  const data=await get('/api/admin/settings'),body=h('div',{class:'stack'}),progress=h('progress',{max:100,value:0,'aria-label':'Avanzamento configurazione'}),caption=h('p',{class:'muted'});
  const names=['Salone e contatti','Orari di apertura','Team','Servizi e listino','Riepilogo'];
  const key=`setup_${state.tenant.id}_${state.me.id}`;let step=Math.min(4,Math.max(0,+pref(key)||0)),saveStep=async()=>{},tracked=null,destroyChild;
  content.append(progress,caption,body);
  const back=button('Indietro',async()=>{if(await canLeave()){step=Math.max(0,step-1);await draw();}});
  back.__disabledWhenIdle=()=>step===0;
  const next=button('Salva e continua',async()=>{await saveStep();if(step<4){step++;await draw();}else{pref(key,'completato');toast('Configurazione completata','ok');location.hash='#/agenda';}},'btn primary');
  actions.append(back,next);
  async function canLeave(){return !tracked?.isDirty()||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true});}
  async function draw(){
    destroyChild?.();destroyChild=null;tracked=null;pref(key,step);progress.value=Math.round(step/4*100);caption.textContent=`Passo ${step+1} di 5 · ${names[step]} · ${progress.value}%`;
    back.disabled=step===0;next.textContent=step===4?'Termina configurazione':step<2?'Salva e continua':'Continua';body.replaceChildren();
    if(step===0){
      const contact=data.settings.contact,f=form([{name:'name',label:'Nome del salone',required:true},{name:'address',label:'Indirizzo',required:true},{name:'phone',label:'Telefono',type:'tel'},{name:'email',label:'Email',type:'email'}],
        {name:data.name,address:contact.address,phone:contact.phone,email:contact.email});tracked=f;body.append(f.el);
      saveStep=async()=>{const v=f.values();await put('/api/admin/settings',{name:v.name,settings:{brand:{name:v.name},contact:{...contact,address:v.address,phone:v.phone,email:v.email}}});data.name=v.name;state.tenant.name=v.name;Object.assign(contact,v);f.markClean();};return;
    }
    if(step===1){
      const f=form(DAYS.map((label,d)=>({name:String(d),label,type:'text',placeholder:'Esempio: 09:00-13:00, 15:00-19:00',hint:'Vuoto = chiuso. Mantieni tutte le fasce della giornata.'})),
        Object.fromEntries(DAYS.map((_,d)=>[d,(data.settings.hours[d]||[]).map(r=>r.join('-')).join(', ')])));tracked=f;body.append(f.el);
      saveStep=async()=>{const v=f.values(),hours={};for(const [d,text]of Object.entries(v)){hours[d]=text.trim()?text.split(',').map(x=>x.trim().split('-').map(s=>s.trim())):[];}
        await put('/api/admin/settings',{settings:{hours}});data.settings.hours=hours;f.markClean();};return;
    }
    if(step===2||step===3){
      const controls=h('div',{class:'row'}),inside=h('div');body.append(h('p',{text:'Usa le funzioni esistenti per aggiungere o modificare i dati reali del salone.'}),controls,inside);
      const mod=step===2?await import('./staff.js'):await import('./services.js');
      const child=await mod.default({content:inside,actions:controls,params:[],setTitle:()=>{}});destroyChild=child?.destroy;
      saveStep=async()=>{const rows=await get(step===2?'/api/admin/staff':'/api/admin/r/services?active=1');if(!rows.some(r=>r.active))throw new Error(step===2?'Aggiungi almeno un operatore attivo':'Aggiungi almeno un servizio attivo');};return;
    }
    const [staff,services]=await Promise.all([get('/api/admin/staff'),get('/api/admin/r/services?active=1')]);
    body.append(h('h2',{text:data.name}),h('p',{text:data.settings.contact.address||'Indirizzo da completare'}),
      h('p',{text:`${staff.filter(s=>s.active).length} operatori attivi · ${services.length} servizi attivi`}),
      h('p',{class:'alert warn',text:'La configurazione guidata non attiva provider, pagamenti o invii fiscali. Le email richiedono il servizio dedicato del salone.'}),
      h('a',{href:'/',target:'_blank',rel:'noopener',text:'Apri il sito pubblico'}));
    saveStep=async()=>{if(!staff.some(s=>s.active)||!services.length)throw new Error('Completa prima Team e Servizi');};
  }
  await draw();return {canLeave,destroy:()=>destroyChild?.()};
}
