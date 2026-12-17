import {h,tabs,modal,busy,confirmDialog,euro,euroIn,form} from '../lib.js';
import {servicePrice,servicePriceLabel} from './service-options.js';

export function cartPicker({services,products,packages,staff,sale,onAdd}){
  const selected=new Map(),search=h('input',{type:'search',placeholder:'Cerca per nome…','aria-label':'Cerca articoli'}),list=h('div',{class:'pick-grid'});
  let kind='servizio';
  const add=h('button',{class:'btn primary',disabled:true},'Aggiungi selezionati (0)');
  const staffSel=h('select',{'aria-label':'Eseguito da'},h('option',{value:''},'Operatore: nessuno'),
    staff.filter(s=>s.active).map(s=>h('option',{value:s.id},s.name)));
  staffSel.value=sale.items.find(i=>i.staff_id)?.staff_id||'';
  function count(){
    const pending=[...selected.values()].some(r=>{const s=r.kind==='servizio'&&services.find(s=>s.id===r.ref_id);return s&&(s.operator_pricing_only||s.operator_prices?.length)&&(!staffSel.value||servicePrice(s,+staffSel.value)===null);});
    add.textContent=`Aggiungi selezionati (${selected.size})`;add.disabled=!selected.size||pending;
  }
  function pick(key,value){selected.has(key)?selected.delete(key):selected.set(key,value);count();draw();}
  function draw(){
    list.replaceChildren();
    const rows=kind==='servizio'?services:kind==='prodotto'?products.filter(p=>p.retail):kind==='pacchetto'?packages:[25,50,100].map(v=>({id:v,name:`Gift card ${euro(v*100)}`,price_cents:v*100}));
    const term=search.value.trim().toLocaleLowerCase('it');
    rows.filter(r=>`${r.name} ${r.sku||''}`.toLocaleLowerCase('it').includes(term)).forEach(r=>{
      const key=`${kind}:${r.id}`,row=selected.get(key),disabled=kind==='pacchetto'&&!sale.customer_id;
      const b=h('button',{class:`pick ${row?'selected':''}`,disabled,'aria-pressed':!!row,
        onclick:()=>pick(key,kind==='giftcard'?{kind,unit_euro:r.price_cents/100}:{kind,ref_id:r.id})},
        h('strong',{text:r.name}),h('small',{text:`${kind==='servizio'?servicePriceLabel(r,+staffSel.value||null):euro(r.price_cents)}${kind==='prodotto'?` · disponibili ${+r.stock}`:''}${disabled?' · prima associa un cliente':''}`}));
      const wrap=h('div',null,b);
      if(row&&kind==='servizio'){
        const cp=sale.packages.filter(p=>!p.service_id||p.service_id===r.id);
        if(cp.length){
          const sel=h('select',{'aria-label':`Copertura ${r.name}`},h('option',{value:''},'Tariffa normale'),
            cp.map(p=>h('option',{value:p.id},`${p.name} · ${p.sessions_total-p.sessions_used} sedute`)));
          sel.value=row.customer_package_id||'';sel.onchange=()=>{row.customer_package_id=sel.value?+sel.value:null;};
          wrap.append(sel);
        }
      }
      list.append(wrap);
    });
    if(!list.children.length)list.append(h('p',{class:'muted',text:'Nessun articolo trovato.'}));
    if(kind==='giftcard'){
      const amount=h('input',{type:'text',inputmode:'decimal',placeholder:'Valore personalizzato €','aria-label':'Valore gift card'});
      list.append(h('div',{class:'stack'},amount,h('button',{class:'btn',onclick:()=>{
        const n=Number(amount.value.replace(',','.'));if(!Number.isFinite(n)||n<=0)return amount.reportValidity();
        pick(`giftcard:${n}`,{kind:'giftcard',unit_euro:n});
      }},'Seleziona importo')));
      for(const [key,r] of selected)if(r.kind==='giftcard'&&![25,50,100].includes(r.unit_euro))list.append(h('button',{class:'pick selected',onclick:()=>pick(key,r)},`Gift card ${euro(r.unit_euro*100)} · rimuovi`));
    }
  }
  const bar=tabs([['servizio','Servizi'],['prodotto','Prodotti'],['giftcard','Gift card'],['pacchetto','Pacchetti']],kind,k=>{kind=k;draw();});
  const priceHint=services.some(s=>s.operator_pricing_only||s.operator_prices?.length)?h('p',{class:'small muted',text:'Per i servizi con prezzo per operatore seleziona “Eseguito da”. Se un prezzo manca, impostalo prima nel listino.'}):null;
  const m=modal({title:'Aggiungi al carrello',size:'side-drawer',body:h('div',{class:'stack'},bar,search,staffSel,priceHint,list),footer:[add],
    beforeClose:()=>!selected.size||confirmDialog('Uscire senza aggiungere gli articoli selezionati?',{ok:'Esci senza aggiungere'})});
  search.oninput=draw;
  staffSel.onchange=()=>{count();draw();};
  add.addEventListener('click',busy(add,async()=>{await onAdd([...selected.values()].map(r=>({...r,staff_id:staffSel.value?+staffSel.value:null})));selected.clear();await m.close();}));
  draw();
}

export function editCartRow(item,sale,staff,onSave){
  const fields=[
    {name:'unit_euro',label:'Prezzo unitario (€)',required:true,type:'number',min:0,step:'0.01'},
    {name:'qty',label:'Quantità',required:true,type:'number',min:item.kind==='prodotto'?0.01:1,step:item.kind==='prodotto'?'0.01':1},
    {name:'discount_type',label:'Tipo sconto',type:'select',empty:false,options:[['euro','Euro'],['percent','Percentuale']]},
    {name:'discount',label:'Sconto di riga',type:'number',min:0,step:'0.01'},
    {name:'staff_id',label:'Eseguito da',type:'select',options:staff.filter(s=>s.active||s.id===item.staff_id).map(s=>[s.id,s.name])},
  ];
  const usable=sale.packages.filter(p=>!p.service_id||p.service_id===item.ref_id);
  if(item.kind==='servizio'&&usable.length)fields.push({name:'customer_package_id',label:'Usa seduta da pacchetto',type:'select',options:usable.map(p=>[p.id,`${p.name} · ${p.sessions_total-p.sessions_used} rimaste`])});
  const f=form(fields,{unit_euro:(item.unit_cents/100).toFixed(2),qty:+item.qty,discount_type:item.discount_percent!==null?'percent':'euro',
    discount:item.discount_percent??((item.discount_value_cents??item.discount_cents)/100),staff_id:item.staff_id||'',customer_package_id:item.customer_package_id||''});
  let dirty=false;
  const save=h('button',{class:'btn primary'},'Salva riga');
  const hints=h('div',{class:'row discount-hints'},[10,20,30,50].map(n=>h('button',{class:'btn sm',onclick:()=>{
    f.inputs.discount_type.inp.value='percent';f.inputs.discount.inp.value=String(n);dirty=true;
  }},`${n}%`)));
  const m=modal({title:item.name,body:h('div',{class:'stack'},h('p',{class:'muted',text:`Prezzo originale: ${euro(item.original_unit_cents??item.unit_cents)}`}),f.el,hints),footer:[save],
    beforeClose:()=>!dirty||confirmDialog('Scartare le modifiche alla riga?',{ok:'Scarta modifiche'})});
  f.el.addEventListener('input',()=>{dirty=true;});
  const cp=f.inputs.customer_package_id?.inp;
  const setCoverage=()=>{const yes=!!cp?.value;f.inputs.unit_euro.inp.disabled=yes;f.inputs.qty.inp.disabled=yes;
    if(yes){f.inputs.unit_euro.inp.value='0';f.inputs.qty.inp.value='1';}
    else if(item.customer_package_id)f.inputs.unit_euro.inp.value=((item.original_unit_cents??0)/100).toFixed(2);};
  if(cp){cp.addEventListener('change',setCoverage);setCoverage();}
  save.addEventListener('click',busy(save,async()=>{
    if(Object.values(f.inputs).some(({inp})=>inp.reportValidity&&!inp.reportValidity()))return;
    const v=f.values(),covered=!!cp?.value;
    await onSave({unit_euro:covered?0:v.unit_euro,qty:covered?1:v.qty,staff_id:v.staff_id||null,
      ...(cp?{customer_package_id:cp.value?+cp.value:null}:{}),
      ...(v.discount_type==='percent'?{discount_percent:v.discount||0}:{discount_euro:v.discount||0})});
    dirty=false;await m.close();
  }));
}
