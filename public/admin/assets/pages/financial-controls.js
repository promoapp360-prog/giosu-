import {h,get,post,modal,form,button,confirmDialog,euro,euroIn,fmtDateTime,state,toast} from '../lib.js';

export function refundDialog(sale,onSaved){
  const remaining=sale.total_cents-(sale.refunded_cents||0);
  const f=form([
    {name:'amount_euro',label:'Importo da restituire (€)',required:true},
    {name:'method',label:'Metodo di restituzione',type:'select',empty:false,options:[['contanti','Contanti'],['carta','Carta'],['giftcard','Gift card']]},
    {name:'gift_code',label:'Gift card esistente (vuoto = nuova gift card)'},
    {name:'reason',label:'Note del rimborso',type:'textarea',required:true},
  ],{amount_euro:euroIn(remaining),method:'contanti'});
  const request_key=crypto.randomUUID();
  const save=button('Conferma rimborso',async()=>{
    const v=f.values();
    if(!await confirmDialog(`Restituire ${v.amount_euro} € tramite ${v.method}? È una registrazione gestionale: il denaro va restituito anche al cliente.`,{danger:true,ok:'Registra rimborso'}))return;
    const r=await post(`/api/admin/sales/${sale.id}/refunds`,{...v,amount_euro:String(v.amount_euro).replace(',','.'),request_key});
    m.close();toast('Rimborso registrato','ok');await onSaved?.(r);
    if(r.gift_code)modal({title:'Credito su gift card',body:h('div',{class:'stack'},h('strong',{text:r.gift_code}),h('p',{text:'Consegna questo codice al cliente.'}))});
  },'btn danger');
  const m=modal({title:`Rimborso conto #${sale.id}`,body:h('div',{class:'stack'},
    h('p',{text:`Totale originale ${euro(sale.total_cents)} · già rimborsato ${euro(sale.refunded_cents||0)} · residuo ${euro(remaining)}.`}),
    h('div',{class:'alert warn',text:'Il rimborso totale riporta l’appuntamento a Confermato e Non pagato, anche se non presentato. Se l’orario è occupato, l’intera operazione viene bloccata. Il parziale non cambia lo stato.'}),
    h('p',{class:'small muted',text:'Serve una cassa aperta oggi. I contanti escono dalla cassa attuale, senza modificare le chiusure precedenti. Nessun rimborso bancario viene inviato automaticamente.'}),f.el),footer:[save]});
  const giftField=f.inputs.gift_code.inp.closest('.field');
  const toggle=()=>{giftField.hidden=f.inputs.method.inp.value!=='giftcard';};f.inputs.method.inp.addEventListener('change',toggle);toggle();
}

export function quoteSection(a){
  const box=h('section',{class:'stack'});
  async function load(){
    const rows=await get(`/api/admin/appointments/${a.id}/quotes`);box.replaceChildren(h('h3',{text:'Preventivi'}));
    if(!rows.length)box.append(h('p',{class:'muted small',text:'Nessun preventivo emesso.'}));
    for(const q of rows)box.append(h('div',{class:'transaction-card stack'},
      h('strong',{text:`${q.document_number} · ${euro(q.total_cents)}${q.status==='annullato'?' · ANNULLATO':''}`}),
      h('div',{class:'small muted',text:`${fmtDateTime(q.created_at)} · ${q.display_name||q.username}`}),
      h('div',{class:'row'},
        h('a',{class:'btn sm',href:`/api/admin/quotes/${q.id}/pdf`,target:'_blank',rel:'noopener'},'Apri PDF / stampa'),
        button('Invia email',async()=>{
          if(await confirmDialog('Inviare il PDF all’email presente nella scheda cliente?')){await post(`/api/admin/quotes/${q.id}/email`,{});toast('Preventivo inviato','ok');}
        },'btn sm'),
        q.status==='emesso'?button('Annulla preventivo',async()=>{
          if(await confirmDialog('Annullare il preventivo? Numero e documento resteranno nello storico.',{danger:true,ok:'Annulla preventivo'})){
            await post(`/api/admin/quotes/${q.id}/cancel`,{});await load();
          }
        },'btn sm danger'):null)));
    if(!state.providers?.email)box.append(h('p',{class:'small muted',text:'Invio email non configurato. PDF e stampa sono disponibili; per l’invio serve il servizio email del salone.'}));
    if(!['completato','assente','cancellato'].includes(a.status))box.append(button('Crea preventivo',()=>edit(),'btn'));
  }
  function edit(){
    const list=h('div',{class:'stack'}),discount=h('input',{type:'number',min:0,step:0.01,value:0,'aria-label':'Sconto totale in euro'}),total=h('strong');
    const inputs=[];
    function calculate(){
      const gross=inputs.reduce((n,r)=>n+Math.round(Number(r.qty.value)*Number(r.price.value)*100),0);
      total.textContent=`Totale preventivo: ${euro(Math.max(0,gross-Math.round(Number(discount.value)*100)))}`;
    }
    function add(name='',unit=0){
      const row={name:h('input',{value:name,placeholder:'Descrizione servizio o prodotto','aria-label':'Descrizione',required:true,maxlength:200}),
        qty:h('input',{type:'number',min:0.01,step:0.01,value:1,'aria-label':'Quantità',required:true}),
        price:h('input',{type:'number',min:0,step:0.01,value:(unit/100).toFixed(2),'aria-label':'Prezzo unitario in euro',required:true})};
      const el=h('div',{class:'quote-row'},row.name,row.qty,row.price,button('Rimuovi',()=>{inputs.splice(inputs.indexOf(row),1);el.remove();calculate();},'btn sm'));
      inputs.push(row);list.append(el);el.addEventListener('input',calculate);calculate();
    }
    a.services.forEach(s=>add(s.name,s.price_cents));
    discount.addEventListener('input',calculate);
    const body=h('div',{class:'stack'},h('p',{class:'small muted',text:'Descrizione · quantità · prezzo unitario (€). Il documento è gestionale, non fiscale.'}),list,
      button('Aggiungi riga',()=>add()),h('label',{class:'field'},h('span',{text:'Sconto totale (€)'}),discount),total);
    const save=button('Emetti preventivo',async()=>{
      if([...body.querySelectorAll('input')].some(i=>!i.reportValidity()))return;
      await post(`/api/admin/appointments/${a.id}/quotes`,{rows:inputs.map(r=>({name:r.name.value,qty:r.qty.value,unit_euro:r.price.value})),discount_euro:discount.value});
      m.close();await load();toast('Preventivo emesso','ok');
    },'btn primary');
    const m=modal({title:'Nuovo preventivo',body,footer:[save]});
  }
  load().catch(e=>{box.replaceChildren(h('p',{class:'alert warn',text:e.message}));});
  return box;
}
