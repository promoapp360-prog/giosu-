import {h,card,busy,euro,euroIn,confirmDialog} from '../lib.js';
export const METHODS=[['contanti','Contanti'],['carta','Carta / POS'],['bancomat','Bancomat'],['satispay','Satispay'],['bonifico','Bonifico'],['giftcard','Gift card'],['altro','Altro']];
const cents=x=>{const n=Number(String(x).replace(',','.'));return Number.isFinite(n)?Math.round(n*100):NaN;};
const label=(name,input)=>h('label',{class:'field'},h('span',{text:name}),input);

export function adjustments(sale,onSave){
  const percent=sale.discount_percent!==null,kind=h('select',{'aria-label':'Tipo sconto totale'},h('option',{value:'euro'},'Euro'),h('option',{value:'percent'},'Percentuale'));
  kind.value=percent?'percent':'euro';
  const value=h('input',{type:'text',inputmode:'decimal','aria-label':'Sconto totale',value:percent?sale.discount_percent:euroIn(sale.discount_value_cents??sale.discount_cents)});
  const coupon=h('input',{type:'text','aria-label':'Codice coupon',value:sale.promo_code||'',placeholder:'Codice coupon'});
  const points=h('input',{type:'number',min:0,step:1,'aria-label':'Punti da usare',value:sale.points_redeemed||0});
  const notes=h('textarea',{rows:2,'aria-label':'Nota interna conto',value:sale.notes||''});notes.value=sale.notes||'';
  const read=()=>({[kind.value==='percent'?'discount_percent':'discount_euro']:value.value.replace(',','.')||0,
    promotion_code:coupon.value.trim()||null,points_redeemed:sale.customer_id&&sale.loyalty.enabled?(+points.value||0):0,notes:notes.value});
  const initial=JSON.stringify(read()),isDirty=()=>initial!==JSON.stringify(read());
  const save=h('button',{class:'btn'},'Applica sconti e note');
  save.addEventListener('click',busy(save,()=>onSave(read())));
  const hints=h('div',{class:'row discount-hints'},[10,20,30,50].map(n=>h('button',{class:'btn sm',onclick:()=>{
    kind.value='percent';value.value=String(n);value.dispatchEvent(new Event('input',{bubbles:true}));
  }},`${n}%`)));
  return {isDirty,el:h('details',{class:'card checkout-adjustments',open:!!(sale.discount_cents||sale.promotion_id||sale.points_redeemed||sale.notes)},
    h('summary',{text:'Sconti, coupon, punti e nota interna'}),h('div',{class:'stack'},h('div',{class:'row'},label('Tipo',kind),label('Sconto sul totale',value)),hints,
    label('Coupon',coupon),sale.customer_id&&sale.loyalty.enabled?label(`Punti (saldo ${sale.customer_points}, minimo ${sale.loyalty.min_redeem_points})`,points):null,
    label('Nota interna, non stampata',notes),save))};
}

export function paymentSection(sale,{onClose,hasUnapplied,onVoid,actionTarget}){
  const rows=h('div',{class:'stack payment-rows'}),balance=h('div',{class:'alert','aria-live':'polite'}),change=h('div',{class:'total-row','aria-live':'polite'});
  const button=h('button',{class:'btn primary',style:{width:'100%',padding:'12px',fontSize:'1rem'}},`Incassa ${euro(sale.total_cents)}`);
  let index=0;
  function read(){return [...rows.children].map(r=>r.read());}
  function refresh(){
    const payments=read();let paid=0,back=0,valid=true;
    for(const p of payments){
      const amount=cents(p.amount_euro);if(!Number.isFinite(amount)||amount<0)valid=false;else paid+=amount;
      if(p.method==='contanti'){
        const received=p.tendered_euro===''?amount:cents(p.tendered_euro);
        if(!Number.isFinite(received)||received<amount)valid=false;else back+=received-amount;
      }
      if(p.method==='giftcard'&&amount>0&&!p.ref)valid=false;
    }
    const remaining=sale.total_cents-paid;
    balance.textContent=!valid?'Controlla importi, contanti ricevuti e codici gift card':remaining===0?'Importo coperto':remaining>0?`Da ripartire: ${euro(remaining)}`:`Quote superiori al dovuto di ${euro(-remaining)}`;
    balance.className=`alert ${valid&&remaining===0?'ok':'warn'}`;
    change.textContent=`Resto da consegnare: ${euro(back)}`;
    button.textContent=`Incassa ${euro(sale.total_cents)}${back?' · resto '+euro(back):''}`;
    button.disabled=!valid||remaining!==0;
  }
  function addRow(method='contanti',amount=''){
    const i=++index,m=h('select',{'aria-label':`Metodo pagamento ${i}`},METHODS.map(([v,l])=>h('option',{value:v},l)));
    m.value=method;
    const quota=h('input',{type:'text',inputmode:'decimal',value:amount,placeholder:'0,00','aria-label':`Quota pagamento ${i}`});
    const received=h('input',{type:'text',inputmode:'decimal',placeholder:'Contanti esatti','aria-label':`Contanti ricevuti ${i}`});
    const ref=h('input',{type:'text',placeholder:'Codice gift card','aria-label':`Codice gift card ${i}`});
    const receivedLabel=label('Contanti ricevuti (€)',received);
    const row=h('div',{class:'payment-row stack'},h('div',{class:'row'},label('Metodo',m),label('Quota da incassare (€)',quota),
      h('button',{class:'btn sm ghost','aria-label':`Rimuovi pagamento ${i}`,onclick:()=>{row.remove();refresh();}},'Rimuovi')),receivedLabel,ref);
    const draw=()=>{receivedLabel.hidden=m.value!=='contanti';ref.hidden=m.value!=='giftcard';refresh();};
    row.read=()=>({method:m.value,amount_euro:quota.value.replace(',','.')||'0',ref:m.value==='giftcard'?ref.value.trim():'',
      ...(m.value==='contanti'?{tendered_euro:received.value.replace(',','.')}: {})});
    for(const input of [m,quota,received,ref])input.addEventListener('input',draw);
    m.addEventListener('change',draw);rows.append(row);draw();
  }
  addRow('contanti',euroIn(sale.total_cents));
  button.addEventListener('click',busy(button,async()=>{
    if(hasUnapplied())throw new Error('Applica prima gli sconti o le note modificati');
    if(!sale.total_cents&&!await confirmDialog('Il totale è zero. Confermi la chiusura senza incasso?',{ok:'Conferma totale zero'}))return;
    await onClose(read());
  }));
  const mix=h('button',{class:'btn sm',onclick:()=>{
    const used=read().reduce((n,p)=>n+(cents(p.amount_euro)||0),0);
    addRow('carta',euroIn(Math.max(0,sale.total_cents-used)));
  }},'Pagamento misto');
  if(actionTarget){button.style.width='auto';button.style.flex='1';actionTarget.append(button);}
  return card('Pagamento',h('div',{class:'stack'},h('p',{class:'small muted',text:'Registra il pagamento effettuato. Carta/POS e bonifico vanno eseguiti con gli strumenti del salone.'}),
    rows,mix,balance,change,actionTarget?null:button,h('button',{class:'btn danger sm',onclick:onVoid},'Annulla conto')));
}
