import {h,icon,get,can,state,modal,button,fullName,fmtDateTime,localParts,STATUS} from './lib.js';

export const SHORTCUTS=[
  ['A','Nuovo appuntamento'],['B','Nuovo blocco'],['M','Blocchi multipli'],['1–9','Settimana dell’operatore N'],['0','Vista giorno'],
  ['← / →','Settimana precedente / successiva'],['CANC','Oggi in vista giorno'],['SPAZIO','Aggiorna calendario'],['/ oppure S','Ricerca rapida'],
];
export function shortcutHelp(){
  modal({title:'Tasti scelta rapida',body:h('div',{class:'stack'},h('p',{class:'muted',text:'I comandi dell’agenda rispettano i permessi del tuo profilo. Non si attivano mentre scrivi in un campo o in una finestra aperta.'}),
    SHORTCUTS.map(([key,label])=>h('div',{class:'row between'},h('kbd',{text:key}),h('span',{text:label}))))});
}
export function quickSearch(pages){
  let timer,sequence=0,closed=false;const results=h('div',{class:'stack'}),input=h('input',{type:'search',placeholder:'Pagine, clienti o appuntamenti…','aria-label':'Ricerca rapida'});
  const m=modal({title:'Ricerca rapida',body:[input,results],onClose:()=>{closed=true;sequence++;clearTimeout(timer);}});
  const link=(title,url,sub)=>button('',async()=>{await m.close();location.hash=url;},'pick');
  function entry(title,url,sub){
    const b=link(title,url,sub);b.append(h('strong',{text:title}),sub?h('small',{text:sub}):null);return b;
  }
  function nav(q){results.replaceChildren(...pages.filter(p=>p.label.toLocaleLowerCase('it').includes(q)).map(p=>entry(p.label,`#/${p.path}`)));}
  input.addEventListener('input',()=>{clearTimeout(timer);const n=++sequence,q=input.value.trim().toLocaleLowerCase('it');nav(q);
    if(q.length<2||state.me.role==='base')return;
    timer=setTimeout(async()=>{try{
      const [clients,appts]=await Promise.all([can('clients.view')?get(`/api/admin/customers?q=${encodeURIComponent(q)}&limit=6`):{rows:[]},can('agenda.view')?get(`/api/admin/appointments/search?q=${encodeURIComponent(q)}`):[]]);
      if(closed||n!==sequence)return;
      if(clients.rows.length)results.append(h('h3',{text:'Clienti'}),...clients.rows.map(c=>entry(fullName(c),`#/clienti/${c.id}`,c.phone)));
      if(appts.length)results.append(h('h3',{text:'Appuntamenti'}),...appts.slice(0,8).map(a=>entry(fullName(a),`#/agenda/${localParts(a.starts_at).date}/${a.id}`,`${fmtDateTime(a.starts_at)} · ${STATUS[a.status]?.[0]||a.status}`)));
      if(!results.children.length)results.append(h('p',{text:'Nessun risultato'}));
    }catch(e){if(!closed&&n===sequence)results.append(h('p',{class:'alert err',text:e.message}));}},250);
  });nav('');
}
export async function activityPanel(){
  const list=await get('/api/admin/agenda/activity');let m;
  m=modal({title:'Notifiche e attività prenotazioni',body:h('div',{class:'stack'},
    h('p',{class:'muted',text:'Ultimi aggiornamenti delle prenotazioni visibili al tuo profilo. Questa lista non indica che un’email o un SMS sia stato inviato.'}),
    list.length?list.map(a=>button(`Appuntamento ${a.id} · ${STATUS[a.status]?.[0]||a.status} · ${fmtDateTime(a.starts_at)}`,async()=>{
      await m.close();location.hash=`#/agenda/${localParts(a.starts_at).date}/${a.id}`;
    })):h('p',{text:'Nessuna attività disponibile'}))});
}
