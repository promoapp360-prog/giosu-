import { h, icon, get, post, put, del, can, state, euro, euroIn, fmtDateTime, fmtTime, fullName, card, kpi, table, tabs, modal, form, formModal, toast, toastErr, confirmDialog, busy, button, cached, loading, today } from '../lib.js';

import {cartPicker,editCartRow} from './cart-picker.js';
import {METHODS,paymentSection,adjustments} from './checkout-payment.js';
const MLBL = Object.fromEntries(METHODS);
import {refundDialog} from './financial-controls.js';

export async function openCheckout(id,{onChange}={}){
  const content=h('div'),actions=h('div',{class:'row',style:{width:'100%'}});let dirty=false,dialog;
  content.addEventListener('input',()=>{dirty=true;});
  dialog=modal({title:`Checkout · conto #${id}`,size:'side-drawer checkout-drawer',body:content,footer:[actions],
    beforeClose:()=>!dirty||confirmDialog('Ci sono valori inseriti ma non applicati. Uscire senza salvarli?',{ok:'Esci senza salvare'})});
  try{await saleEditor({content,actions,setTitle:()=>{},embedded:true,onChange:()=>{dirty=false;onChange?.();},onExit:()=>{dirty=false;dialog.close();onChange?.();}},id);}
  catch(e){dialog.close();toastErr(e);}
  return dialog;
}

export default async function (ui) {
  const page=await overview(ui);
  if(ui.params[0])await openCheckout(+ui.params[0],{onChange:page.reload});
  return page;
}

async function overview({ content, actions }) {
  const show=id=>openCheckout(id,{onChange:load});
  actions.append(button('Nuova vendita',async()=>{const s=await post('/api/admin/sales',{});await show(s.id);},'btn primary'));
  if (can('cash.reports')) actions.append(h('button', { class: 'btn', onclick: () => expenseDialog(load) }, 'Registra spesa'));
  const body = h('div'); content.append(body);
  async function load() {
    body.innerHTML = ''; body.appendChild(loading());
    let d; try { d = await get('/api/admin/cash/session'); } catch (e) { body.innerHTML = ''; return toastErr(e); }
    body.innerHTML = '';
    const s = d.session;
    body.append(h('div', { class: 'alert', style: { marginBottom: '14px' } }, 'La cassa registra gli incassi a fini gestionali. ', h('strong', { text: 'Non emette scontrini o documenti fiscali' }), ': continua a usare il registratore telematico (integrazione certificata prevista in futuro).'));
    if (!s) {
      const amt = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0,00', style: { width: '140px' } });
      const b = button('Apri cassa', async () => { await post('/api/admin/cash/open', { opening: amt.value.replace(',', '.') || 0 }); toast('Cassa aperta', 'ok'); load(); }, 'btn primary');
      body.append(card('Cassa chiusa', h('div', { class: 'row' }, h('label', { class: 'field' }, h('span', { text: 'Fondo cassa iniziale (€)' }), amt), b)));
    } else {
      const sum = d.summary;
      body.append(h('div', { class: 'grid g4' },
        kpi('Cassa aperta', fmtTime(s.opened_at), `da ${s.opened_by_name || ''} · fondo ${euro(s.opening_cents)}`),
        kpi('Incassato', euro(sum.total_cents), `${sum.sales} conti chiusi`),
        kpi('Contanti', euro((sum.by_method.find(m => m.method === 'contanti') || {}).total || 0)),
        kpi('Elettronico', euro(sum.by_method.filter(m => m.method !== 'contanti').reduce((a, m) => a + m.total, 0)), sum.by_method.filter(m => m.method !== 'contanti').map(m => `${MLBL[m.method] || m.method} ${euro(m.total)}`).join(' · '))),
       h('div', { class: 'row end', style: { margin: '12px 0' } },
         ['versamento','prelievo','spesa'].map(kind=>h('button',{class:'btn',onclick:()=>movementDialog(kind,load)},kind[0].toUpperCase()+kind.slice(1))),
         h('button', { class: 'btn', onclick: () => closeDialog(s,sum) }, 'Chiusura cassa')),
       card('Contanti attesi nel cassetto',h('div',{class:'stack'},h('strong',{text:euro(sum.expected_cents)}),
         h('p',{class:'small muted',text:`Fondo + incassi netti contanti + versamenti − prelievi − spese. Rimborsi già detratti una sola volta.`}))),
       card('Movimenti di cassa',table([{label:'Ora',render:m=>fmtTime(m.created_at)},{label:'Tipo',key:'kind'},{label:'Motivo',key:'description'},
         {label:'Operatore',render:m=>m.display_name||m.username||'—'},{label:'Importo',render:m=>`${m.kind==='versamento'?'+':'−'} ${euro(m.amount_cents)}`}],sum.movements,{empty:'Nessun movimento'})));
      if(sum.refund_cents)body.append(card('Rimborsi della sessione',h('div',{class:'stack'},h('strong',{text:euro(sum.refund_cents)}),
        h('p',{class:'small muted',text:'Già detratti dagli incassi netti e dai metodi di restituzione. Le chiusure precedenti non vengono modificate.'}),
        sum.movements.filter(m=>m.kind==='rimborso').map(m=>h('div',{class:'row between'},h('span',{text:`${fmtTime(m.created_at)} · ${m.description}`}),h('strong',{text:'− '+euro(m.amount_cents)}))))));
    }
    body.append(h('div', { class: 'grid g2' },
      card('Conti aperti', table([{ label: 'Aperto', render: x => fmtTime(x.created_at) }, { label: 'Cliente', render: x => x.first_name ? fullName(x) : h('span', { class: 'muted', text: 'Cliente occasionale' }) },
        { label: 'Totale', render: x => euro(x.total_cents), class: 'right mono' }], d.open_sales, { onRow: x => show(x.id), empty: 'Nessun conto aperto' })),
      card('Incassi di oggi', table([{ label: 'Ora', render: x => fmtTime(x.closed_at) }, { label: 'Cliente', render: x => x.first_name ? fullName(x) : '—' }, { label: 'Pagamento', render: x => (x.methods || '').split(', ').map(m => MLBL[m] || m).join(', ') },
        { label: 'Netto', render: x => euro(x.total_cents-(x.refunded_cents||0)), class: 'right mono' }], d.closed_today, { onRow: x => show(x.id), empty: 'Nessun incasso oggi' }))));
    if(can('cash.reports')){
      const from=h('input',{type:'date',value:today(),'aria-label':'Storico dal'}),to=h('input',{type:'date',value:today(),'aria-label':'Storico al'}),out=h('div');
      const search=button('Cerca vendite',async()=>{
        const rows=await get(`/api/admin/sales?from=${from.value}&to=${to.value}`);
        out.replaceChildren(table([{label:'Data',render:s=>fmtDateTime(s.closed_at||s.created_at)},{label:'Conto',render:s=>`#${s.id}`},
          {label:'Cliente',render:fullName},{label:'Stato',key:'status'},{label:'Netto',render:s=>euro(s.total_cents-s.refunded_cents)}],rows,{onRow:s=>show(s.id),empty:'Nessuna vendita nel periodo'}));
      });
      body.append(card('Storico vendite',h('div',{class:'stack'},h('div',{class:'row'},from,to,search),out)));
      const expFrom=h('input',{type:'date',value:today().slice(0,8)+'01','aria-label':'Spese dal'}),expTo=h('input',{type:'date',value:today(),'aria-label':'Spese al'}),expOut=h('div');
      const searchExp=button('Cerca spese',async()=>{
        const [allExp,suppliers]=await Promise.all([get('/api/admin/r/expenses'),get('/api/admin/r/suppliers').catch(()=>[])]);
        const supMap=new Map(suppliers.map(s=>[s.id,s.name]));
        const rows=allExp.filter(x=>{const d=String(x.spent_on||'').slice(0,10);return (!expFrom.value||d>=expFrom.value)&&(!expTo.value||d<=expTo.value);});
        expOut.replaceChildren(table([
          {label:'Data',render:x=>String(x.spent_on||'').slice(0,10)},
          {label:'Categoria',key:'category'},
          {label:'Fornitore',render:x=>x.supplier_id?(supMap.get(x.supplier_id)||`#${x.supplier_id}`):'—'},
          {label:'Descrizione',key:'description'},
          {label:'Metodo',render:x=>MLBL[x.method]||x.method||'—'},
          {label:'Importo',render:x=>euro(x.amount_cents),class:'right mono'},
        ],rows,{empty:'Nessuna spesa nel periodo'}));
      });
      body.append(card('Elenco spese',h('div',{class:'stack'},h('div',{class:'row'},expFrom,expTo,searchExp),expOut)));
    }
  }
  function closeDialog(s,summary) {
    const counted = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0,00' });
    const notes = h('textarea', { rows: 2 });
    const b = h('button', { class: 'btn primary' }, 'Chiudi cassa');
    let expected=summary.expected_cents;
    const expectedLabel=h('strong',{text:`Contanti attesi: ${euro(expected)}`});
    const refresh=button('Aggiorna atteso',async()=>{const d=await get('/api/admin/cash/session');if(d.session?.id!==s.id)throw new Error('La sessione di cassa è cambiata. Riapri la chiusura.');expected=d.summary.expected_cents;expectedLabel.textContent=`Contanti attesi: ${euro(expected)}`;});
    const m = modal({ title: 'Chiusura cassa', size: 'narrow', body: h('div', { class: 'stack' },expectedLabel,refresh, h('label', { class: 'field' }, h('span', { text: 'Contanti contati nel cassetto (€)' }), counted), h('label', { class: 'field' }, h('span', { text: 'Note' }), notes)), footer: [b] });
    b.addEventListener('click', busy(b, async () => {
      const value=Number(counted.value.replace(',','.'));
      if(counted.value.trim()===''||!Number.isFinite(value)||value<0)throw new Error('Indica i contanti contati');
      const difference=Math.round(value*100)-expected;
      if(difference&&!await confirmDialog(`Differenza rispetto all’atteso: ${euro(difference)}. Confermi la chiusura con questa differenza?`,{ok:'Conferma differenza',danger:true}))return;
      const r = await post('/api/admin/cash/close', { counted: counted.value.replace(',', '.'), notes: notes.value,expected_cents:expected,session_id:s.id });
      m.close();
      const diff = r.difference_cents;
      modal({ title: 'Cassa chiusa', size: 'narrow', body: h('div', { class: 'stack' }, h('div', { class: 'row between' }, 'Atteso in contanti', h('strong', { text: euro(r.session.expected_cents) })),
        h('div', { class: 'row between' }, 'Contato', h('strong', { text: euro(r.session.counted_cents) })),
        h('div', { class: `alert ${diff === 0 ? 'ok' : 'warn'}`, text: diff === 0 ? 'Cassa quadrata ✓' : `Differenza: ${euro(diff)}` }),
        h('div', { class: 'row between' }, 'Totale incassato', h('strong', { text: euro(r.summary.total_cents) }))) });
      load();
    }));
  }
  load();
  const onCash = () => load();
  window.addEventListener('pa:cash', onCash);
  return { reload:load,destroy: () => window.removeEventListener('pa:cash', onCash) };
}

function movementDialog(kind,reload){
  const f=form([{name:'amount_euro',label:'Importo (€)',type:'number',min:0.01,step:'0.01',required:true},
    {name:'description',label:'Motivo',required:true,full:true}]);
  const key=crypto.randomUUID(),save=h('button',{class:'btn primary'},'Registra movimento');
  const m=modal({title:`${kind[0].toUpperCase()+kind.slice(1)} di contanti`,size:'narrow',body:f.el,footer:[save]});
  save.addEventListener('click',busy(save,async()=>{const v=f.values();
    if(!await confirmDialog(`Confermi ${kind} di ${euro(Math.round(Number(v.amount_euro)*100))} per “${v.description}”?`,{ok:'Conferma movimento'}))return;
    await post('/api/admin/cash/movements',{kind,...v,request_key:key});m.close();toast('Movimento registrato','ok');reload();
  }));
}

async function expenseDialog(onSaved) {
  let suppliers = [];
  try { suppliers = await get('/api/admin/r/suppliers'); } catch (_) {}
  formModal({ title: 'Registra spesa', fields: [
    { name: 'spent_on', label: 'Data', type: 'date', required: true }, { name: 'amount_cents', label: 'Importo (€)', type: 'money', required: true },
    { name: 'category', label: 'Categoria', type: 'select', empty: false, options: ['prodotti', 'affitto', 'utenze', 'personale', 'attrezzature', 'marketing', 'tasse', 'altro'].map(x => [x, x[0].toUpperCase() + x.slice(1)]) },
    { name: 'method', label: 'Pagata con', type: 'select', options: METHODS.filter(m => m[0] !== 'giftcard') },
    { name: 'supplier_id', label: 'Fornitore (facoltativo)', type: 'select', options: suppliers.map(s => [s.id, s.name]) },
    { name: 'description', label: 'Descrizione', required: true, full: true }],
  values: { spent_on: today(), category: 'prodotti' }, onSave: async v => {
    const payload = { ...v, supplier_id: v.supplier_id ? +v.supplier_id : null };
    await post('/api/admin/r/expenses', payload);
    if (onSaved) await onSaved();
  } });
}

async function saleEditor({ content, actions, setTitle,embedded=false,onChange,onExit }, id) {
  if(!embedded)actions.append(h('a', { class: 'btn', href: '#/cassa' }, '← Cassa'));
  const [services, products, packages, staff] = await Promise.all([
    cached('services', '/api/admin/r/services?active=1'), get('/api/admin/r/products?active=1'), get('/api/admin/r/packages?active=1'), cached('staff', '/api/admin/staff')]);
  let S;const closeKey=crypto.randomUUID(),emailKey=crypto.randomUUID();
  const body = h('div'); content.append(body);
  async function load() { S = await get(`/api/admin/sales/${id}`); setTitle(`Conto #${id}`); render(); }
  const reloadButton=button('Ricarica',async()=>{if(await confirmDialog('Ricaricare il conto scartando eventuali valori non applicati?',{ok:'Ricarica conto'}))await load();});
  reloadButton.setAttribute('aria-label','Ricarica conto');
  async function act(fn) { try { S = await fn(); render(); } catch (e) { toastErr(e); } }
  function render() {
    onChange?.(S);
    actions.replaceChildren(reloadButton);
    body.innerHTML = '';
    const open = S.status === 'aperta';
    // --- colonna sinistra: voci e aggiunta
    const left = h('div', { class: 'stack' });
    const custRow = h('div', { class: 'row between' }, h('div', null, h('div', { class: 'small muted', text: 'Cliente' }), h('strong', { text: S.customer_id ? fullName(S) : 'Cliente occasionale' }),
      S.customer_id && state.tenant.modules.loyalty !== false ? h('span', { class: 'badge', style: { marginLeft: '8px' }, text: `${S.customer_points} punti` }) : null),
      open ? h('button', { class: 'btn sm', onclick: pickCustomer }, S.customer_id ? 'Cambia' : 'Associa cliente') : null);
    left.append(card(null, custRow));
    left.append(card('Voci del conto', S.items.length ? h('div', null, S.items.map(it => h('div', { class: 'line-item' },
      h('div', { class: 'grow' }, h('div', { style: { fontWeight: 600 }, text: it.name }), h('div', { class: 'small muted', text: `${+it.qty} × ${euro(it.unit_cents)}${it.discount_cents ? ' − ' + euro(it.discount_cents) : ''}${it.staff_name ? ' · ' + it.staff_name : ''}` }),
        h('div',{class:'small muted',text:`Prezzo originale ${euro(it.original_unit_cents??it.unit_cents)}`})),
      h('strong', { class: 'mono', text: euro(it.total_cents) }),
      open?h('button',{class:'btn sm','aria-label':`Modifica ${it.name}`,onclick:()=>editCartRow(it,S,staff,async b=>{S=await put(`/api/admin/sales/${id}/items/${it.id}`,{...b,version:S.version});render();})},'Modifica'):null,
      open ? h('button', { class: 'btn sm ghost', 'aria-label': 'Rimuovi', onclick: () => act(() => del(`/api/admin/sales/${id}/items/${it.id}?version=${S.version}`)) }, icon('trash')) : null))) : h('div', { class: 'empty', text: 'Aggiungi servizi o prodotti' })));
    if (open) {
      left.append(h('button',{class:'btn primary',onclick:()=>cartPicker({services,products,packages,staff,sale:S,onAdd:async items=>{
        S=await post(`/api/admin/sales/${id}/items/batch`,{items,version:S.version});render();
      }})},`Aggiungi al carrello · ${S.items.length} righe`));
    }
    // --- colonna destra: totali e pagamento
    const right = h('div', { class: 'stack' });
    const tot = h('div', null,
      h('div', { class: 'total-row' }, h('span', { text: 'Subtotale' }), h('span', { class: 'mono', text: euro(S.subtotal_cents) })),
      S.promo_discount_cents ? h('div', { class: 'total-row' }, h('span', { text: `Promozione: ${S.promo_title}` }), h('span', { class: 'mono', text: '− ' + euro(S.promo_discount_cents) })) : null,
      S.discount_cents ? h('div', { class: 'total-row' }, h('span', { text: 'Sconto' }), h('span', { class: 'mono', text: '− ' + euro(S.discount_cents) })) : null,
      S.points_value_cents ? h('div', { class: 'total-row' }, h('span', { text: `Sconto fedeltà (${S.points_redeemed} punti)` }), h('span', { class: 'mono', text: '− ' + euro(S.points_value_cents) })) : null,
      h('div', { class: 'total-row big' }, h('span', { text: 'Totale' }), h('span', { class: 'mono', text: euro(S.total_cents) })));
    right.append(card(open ? 'Totale' : `Conto ${S.status}`, tot));
    if (open) {
      const adj=adjustments(S,async b=>{S=await put(`/api/admin/sales/${id}`,{...b,version:S.version});render();});
      right.append(adj.el,paymentSection(S,{actionTarget:actions,hasUnapplied:adj.isDirty,onClose:async payments=>{
        const result=await post(`/api/admin/sales/${id}/close`,{payments,version:S.version,request_key:closeKey});
        S=result;render();toast('Conto chiuso','ok');
        if(result.created.giftcards.length)modal({title:'Gift card emesse',size:'narrow',body:h('div',{class:'stack'},result.created.giftcards.map(g=>
          h('div',{class:'alert ok'},h('strong',{text:g.code}),h('p',{text:`Valore ${euro(g.initial_cents)} · scadenza ${g.expires_on}`}))))});
      },onVoid:async()=>{if(await confirmDialog('Annullare il conto senza registrare incassi?',{danger:true})){
        try{await post(`/api/admin/sales/${id}/void`,{version:S.version});if(embedded)onExit?.();else location.hash='#/cassa';}catch(e){toastErr(e);}
      }}}));
    } else {
      if(S.status==='chiusa')right.append(card('Ricevuta gestionale',h('div',{class:'stack'},h('strong',{text:'Documento non fiscale'}),
        h('p',{class:'small muted',text:'Non sostituisce il documento commerciale del registratore telematico. Nessun invio fiscale attivo.'}),
        !state.providers?.email?h('p',{class:'alert warn',text:'Invio email non configurato: occorre il provider del salone.'}):null,
        h('a',{class:'btn',href:`/api/admin/sales/${id}/receipt.pdf`,target:'_blank',rel:'noopener'},'Apri / stampa ricevuta PDF'),
        button('Invia ricevuta via email',async()=>{
          if(!await confirmDialog('Inviare al recapito del cliente? Verifica eventuali invii precedenti nel registro messaggi prima di richiederne un altro.',{ok:'Invia ricevuta'}))return;
          await post(`/api/admin/sales/${id}/receipt/email`,{request_key:emailKey});toast('Ricevuta inviata','ok');
        }))));
      right.append(card('Pagamenti', h('div', null, S.payments.map(p => h('div', { class: 'total-row' }, h('span', { text: `${MLBL[p.method] || p.method}${p.ref ? ' · ' + p.ref : ''}` }), h('span', { class: 'mono', text: euro(p.amount_cents) }))),
        S.points_earned ? h('div', { class: 'small muted', style: { marginTop: '8px' }, text: `Punti fedeltà accumulati: +${S.points_earned}` }) : null,
        h('div', { class: 'small muted', text: `Chiuso il ${fmtDateTime(S.closed_at)}` }))));
      if(S.refunded_cents)right.append(card('Rettifiche',h('div',{class:'stack'},
        h('strong',{text:`Rimborsato ${euro(S.refunded_cents)} · netto ${euro(S.paid_cents)}`}),
        S.refunds.map(r=>h('div',{class:'transaction-card'},h('strong',{text:`${fmtDateTime(r.created_at)} · ${euro(r.amount_cents)} · ${MLBL[r.method]||r.method}`}),
          h('p',{text:r.reason}),r.gift_code?h('p',{text:`Gift card ${r.gift_code}`}):null)))));
      if(S.status==='chiusa'&&!S.fully_refunded_at&&S.total_cents>S.refunded_cents&&can('cash.refund'))
        right.append(h('button',{class:'btn danger',onclick:()=>refundDialog(S,()=>load())},'Rimborso totale / parziale'));
      if(S.zero_reversal)right.append(card('Conto a zero rettificato',h('p',{text:`${fmtDateTime(S.zero_reversal.created_at)} · ${S.zero_reversal.data.reason}. Nessun movimento di denaro; benefici ripristinati.`})));
      if(S.status==='chiusa'&&S.total_cents===0&&!S.fully_refunded_at&&can('cash.refund'))right.append(button('Storna conto a zero',async()=>{
        const f=form([{name:'reason',label:'Motivo obbligatorio',required:true,type:'textarea'}]),save=h('button',{class:'btn danger'},'Conferma storno a zero'),key=crypto.randomUUID();
        const m=modal({title:'Rettifica conto a totale zero',size:'narrow',body:h('div',{class:'stack'},h('p',{text:'Ripristina benefici e disponibilità senza registrare un rimborso monetario. Il documento originale resta nello storico.'}),f.el),footer:[save]});
        save.addEventListener('click',busy(save,async()=>{const v=f.values();await post(`/api/admin/sales/${id}/reverse-zero`,{...v,request_key:key});m.close();await load();}));
      },'btn danger'));
    }
    body.append(h('div', { class: 'pos' }, left, right));
  }
  function pickCustomer() {
    const res = h('div');
    const inp = h('input', { type: 'search', placeholder: 'Nome o telefono…' });
    let t;
    inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      res.innerHTML = ''; if (inp.value.trim().length < 2) return;
      const r = await get(`/api/admin/customers?q=${encodeURIComponent(inp.value.trim())}&limit=10`);
      r.rows.forEach(c => {
        const pick=button('',async()=>{S=await put(`/api/admin/sales/${id}`,{customer_id:c.id,version:S.version});render();m.close();},'pick');
        pick.style.width='100%';pick.style.marginTop='6px';pick.append(h('strong',{text:fullName(c)}),h('small',{text:`${c.phone||''} · ${c.points} punti`}));
        res.append(pick);
      });
    }, 250); });
    const remove=button('Rimuovi cliente',async()=>{S=await put(`/api/admin/sales/${id}`,{customer_id:null,version:S.version});render();m.close();},'btn sm');
    const m = modal({ title: 'Associa cliente', size: 'narrow', body: [inp, res, S.customer_id?remove:null] });
  }
  await load();
}
