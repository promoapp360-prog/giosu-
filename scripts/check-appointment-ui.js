'use strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
// Prova reale nel browser, senza nuove dipendenze. Tutti i dati sono sintetici e
// rimangono in una transazione infine annullata. Non avvia scheduler né migrazioni.
// RUN_APPOINTMENT_UI_TEST=1 node --experimental-websocket scripts/check-appointment-ui.js
if(process.env.RUN_APPOINTMENT_UI_TEST!=='1')throw new Error('Prova opt-in: richiede RUN_APPOINTMENT_UI_TEST=1');
const {spawn}=require('node:child_process'),{randomUUID}=require('node:crypto'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const __dirname=path.dirname(fileURLToPath(import.meta.url));
const db=require('../server/lib/db'),auth=require('../server/lib/auth'),U=require('../server/lib/util'),booking=require('../server/lib/booking');
const {hydrate}=require('../server/lib/tenant'),hooks=require('../server/lib/hooks');
const notifications=require('../server/lib/notifications');
const {server}=require('../server/index');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const assert=(v,m)=>{if(!v)throw new Error(m);};

async function main(){
  const client=await db.pool.connect(),saved={query:db.query,one:db.one,many:db.many,tx:db.tx},originalHooks={...hooks},originalProviders=notifications.providers;
  let sqlQueue=Promise.resolve();
  const query=(s,p)=>{const next=sqlQueue.then(()=>client.query(s,p));sqlQueue=next.catch(()=>{});return next;};
  const q={query,one:async(s,p)=>(await query(s,p)).rows[0]||null,many:async(s,p)=>(await query(s,p)).rows};
  let chrome,ws,profile,sequence=0,sessionId,txQueue=Promise.resolve();
  const pending=new Map(),exceptions=[],checks=[];
  await client.query('BEGIN');
  try{
    Object.assign(db,q,{tx:fn=>{
      const next=txQueue.then(async()=>{const sp=`ui_${++sequence}`;await query(`SAVEPOINT ${sp}`);
        try{const v=await fn(q);await query(`RELEASE SAVEPOINT ${sp}`);return v;}
        catch(e){await query(`ROLLBACK TO SAVEPOINT ${sp}`);await query(`RELEASE SAVEPOINT ${sp}`);throw e;}
      });txQueue=next.catch(()=>{});return next;
    }});
    for(const key of ['onCreated','onRescheduled','onStatus','changed'])hooks[key]=()=>{};
    notifications.providers=()=>({email:null,whatsapp:null});
    const slug=`ui-${randomUUID()}`;process.env.DEFAULT_TENANT=slug;
    const hours=Object.fromEntries(Array.from({length:7},(_,i)=>[i,[['00:00','23:59']]]));
    const tenant=hydrate(await q.one('INSERT INTO tenants(slug,name,settings) VALUES($1,$2,$3) RETURNING *',[slug,'Verifica interfaccia',{hours}]));
    const staff=await q.one('INSERT INTO staff(tenant_id,name) VALUES($1,$2) RETURNING *',[tenant.id,'Operatore test']);
    let cashFixtures;
    if(process.env.RUN_CHECKOUT_UI_TEST==='1'||process.env.RUN_AGENDA_UI_TEST==='1'){
      const second=await q.one(`INSERT INTO staff(tenant_id,name) VALUES($1,'Secondo test') RETURNING *`,[tenant.id]);
      await q.query(`INSERT INTO products(tenant_id,name,stock,price_cents,retail) VALUES($1,'Shampoo test',5,1000,true)`,[tenant.id]);
      await q.query(`INSERT INTO packages(tenant_id,name,sessions,price_cents) VALUES($1,'Pacchetto prova',3,3000)`,[tenant.id]);
      const gift=await q.one(`INSERT INTO gift_cards(tenant_id,code,initial_cents,balance_cents) VALUES($1,$2,1000,1000) RETURNING *`,[tenant.id,U.giftCode()]);
      cashFixtures={second,gift};
    }
    const passwords={};
    for(const role of ['admin','operator','base']){
      passwords[role]=U.token(24);
      await q.query(`INSERT INTO users(tenant_id,username,password_hash,role,access_level,staff_id)
        VALUES($1,$2,$3,$4,$5,$6)`,[tenant.id,`ui-${role}`,auth.hashPassword(passwords[role]),role==='base'?'operator':role,role==='base'?'base':null,staff.id]);
    }
    const owner=await q.one(`SELECT id FROM users WHERE tenant_id=$1 AND role='admin'`,[tenant.id]);
    const customer=await q.one(`INSERT INTO customers(tenant_id,first_name,last_name,phone) VALUES($1,'Cliente','Verifica','+390000000000') RETURNING *`,[tenant.id]);
    await q.query(`UPDATE customers SET preferences='Preferisce appuntamenti nel pomeriggio',notes='Sensibilità sintetica da mostrare prima del servizio' WHERE id=$1`,[customer.id]);
    await q.query(`INSERT INTO customer_notes(tenant_id,customer_id,kind,body) VALUES($1,$2,'tecnica','Formula sintetica di verifica')`,[tenant.id,customer.id]);
    const svc=await q.one(`INSERT INTO services(tenant_id,audience,name,price_cents,duration_min) VALUES($1,'donna','Taglio verifica',2000,30) RETURNING *`,[tenant.id]);
    const date=U.todayLocal(),nextDay=U.addDays(date,1);
    const appt=await booking.createAppointment({tenant,date,time:'09:00',staffId:staff.id,serviceIds:[svc.id],customerId:customer.id,userId:owner.id,publicMode:false});
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(22550,'127.0.0.1',resolve);});
    profile=await fs.mkdtemp(path.join(os.tmpdir(),'salone-ui-'));
    chrome=spawn('chromium',['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:['ignore','ignore','pipe']});
    const endpoint=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Chromium non avviato')),15000);
      chrome.on('error',reject);chrome.stderr.on('data',d=>{const m=/DevTools listening on (ws:\/\/\S+)/.exec(String(d));if(m){clearTimeout(timer);resolve(m[1]);}});
    });
    ws=new WebSocket(endpoint);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
    ws.addEventListener('message',e=>{
      const m=JSON.parse(e.data);
      if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}}
      if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.text+': '+(m.params.exceptionDetails.exception?.description||''));
    });
    let msg=0;
    const send=(method,params={},sid=sessionId)=>new Promise((resolve,reject)=>{const id=++msg;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sid?{sessionId:sid}:{})}));});
    const target=await send('Target.createTarget',{url:'about:blank'});
    sessionId=(await send('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
    await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Network.setCacheDisabled',{cacheDisabled:true});
    const evaluate=async expression=>{
      const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;
    };
    async function until(expression,label){
      for(let i=0;i<80;i++){try{if(await evaluate(expression))return;}catch{}await sleep(125);}
      throw new Error(`Attesa fallita: ${label}; ${await evaluate(`JSON.stringify({titolo:document.querySelector('.topbar h1')?.textContent,modali:[...document.querySelectorAll('.modal h2')].map(e=>e.textContent),pannello:document.querySelector('.appointment-panel')?.textContent.slice(0,500),avvisi:document.querySelector('#toasts')?.textContent})`)}; ${exceptions.join('; ')}`);
    }
    async function click(text){
      const ok=await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&!b.disabled&&b.textContent.trim()===${JSON.stringify(text)}).at(-1);if(!b)return false;b.click();return true;})()`);
      assert(ok,`Pulsante non disponibile: ${text}`);await sleep(160);
    }
    async function fill(selector,value){
      assert(await evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(selector)});if(!i)return false;i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`),`Campo non trovato: ${selector}`);
    }
    async function api(method,url,body){
      return evaluate(`(async()=>{const r=await fetch(${JSON.stringify(url)},{method:${JSON.stringify(method)},headers:{'X-Requested-With':'PromoApp','Content-Type':'application/json'},${body===undefined?'':`body:JSON.stringify(${JSON.stringify(body)}),`}});const d=await r.json();if(!r.ok)throw new Error(d.error);return d;})()`);
    }
    async function login(role){
      await send('Page.navigate',{url:'http://127.0.0.1:22550/admin'});
      await until(`!!document.querySelector('input[type=password]')`,'modulo accesso');
      await fill('input[type=password]',passwords[role]);await click('Accedi');
      await until(`!!document.querySelector('.nav')`,'accesso riuscito');
      await evaluate(`location.hash='#/agenda/${date}'`);
      await until(`document.querySelectorAll('.appt').length>0`,'agenda caricata');
    }
    async function openAppointment(time,touch=false,appointmentId=appt.id){
      const rect=await evaluate(`(()=>{const e=document.querySelector('.appt[data-appointment-id="${appointmentId}"]');if(!e||!e.getAttribute('aria-label').startsWith(${JSON.stringify(time)}))return null;e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return{x:r.left+Math.min(30,r.width/2),y:r.top+Math.min(12,r.height/2)};})()`);
      assert(rect,'Appuntamento non trovato');
      if(touch){await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[rect]});await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
      else{await send('Input.dispatchMouseEvent',{type:'mousePressed',...rect,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',...rect,button:'left',clickCount:1});}
      await until(`!!document.querySelector('.side-drawer')`,'scheda laterale');
    }
    async function closePanel(){
      await evaluate(`document.querySelector('.side-drawer .modal-h button').click()`);
      await until(`!document.querySelector('.side-drawer')`,'chiusura scheda');
    }
    async function shot(name){
      await until(`!document.querySelector('#toasts .toast')`,'notifiche chiuse');await sleep(250);
      await fs.mkdir(path.join(__dirname,'../screenshots'),{recursive:true});
      const s=await send('Page.captureScreenshot',{format:'jpeg',quality:70,captureBeyondViewport:false});
      await fs.writeFile(path.join(__dirname,`../screenshots/${name}.jpg`),Buffer.from(s.data,'base64'));
    }
    await send('Emulation.setDeviceMetricsOverride',{width:1365,height:900,deviceScaleFactor:1,mobile:false});
    await login('admin');checks.push('accesso reale con sola password');
    await openAppointment('09:00');
    assert((await api('GET',`/api/admin/appointments/${appt.id}`)).customer_id===customer.id,'Scheda appuntamento senza cliente');
    assert((await api('GET',`/api/admin/customers/${customer.id}`)).notes.some(n=>n.body==='Formula sintetica di verifica'),'Nota tecnica sintetica non disponibile via API');
    await until(`document.querySelector('.appointment-panel')?.textContent.includes('Formula sintetica di verifica')`,'note tecniche caricate');
    assert(await evaluate(`(()=>{const t=document.querySelector('.appointment-panel').textContent;return t.includes('Preferisce appuntamenti nel pomeriggio')&&t.includes('Sensibilità sintetica da mostrare prima del servizio')&&t.indexOf('Preferenze da rispettare')<t.indexOf('Servizi')&&t.indexOf('Note importanti per il team')<t.indexOf('Servizi')&&t.indexOf('Formula sintetica di verifica')<t.indexOf('Servizi');})()`),'Note cliente non visibili prima dei servizi');
    await click('Modifica contatti');
    await fill('.contact-editor input[type=email]','ui-check@example.invalid');await click('Salva contatti');
    await until(`document.querySelector('.appointment-panel').textContent.includes('ui-check@example.invalid')&&!document.querySelector('.contact-editor input')`,'contatti salvati');
    await fill('textarea[aria-label=\"Nuova nota appuntamento\"]','Nota sintetica di verifica');
    await click('Salva nuova nota');await until(`!!document.querySelector('.note-paper')`,'nota persistita');
    await click('Crea preventivo');await click('Emetti preventivo');
    await until(`!!document.querySelector('a[href*=\"/quotes/\"]')`,'preventivo emesso');
    assert(await evaluate(`(async()=>{const r=await fetch(document.querySelector('a[href*="/quotes/"]').href);return r.headers.get('content-type')==='application/pdf'&&(await r.text()).startsWith('%PDF-');})()`),'PDF non disponibile');
    await shot('gio-1b-desktop');checks.push('contatti inline, nota, preventivo e PDF');
    await click('Riprogramma');await click('Scegli data / orario');
    await fill('.modal input[type=time]','09:05');await click('Continua');await click('Conferma spostamento');
    await until(`!document.querySelector('.placement-bar')`,'spostamento confermato');
    assert(U.localParts(new Date((await api('GET',`/api/admin/appointments/${appt.id}`)).starts_at)).time==='09:05','appuntamento non spostato');
    await openAppointment('09:05');await click('Riprenota');
    await evaluate(`document.querySelector('button[aria-label="Successivo"]').click()`);
    await until(`!!document.querySelector('.placement-bar')`,'barra dopo cambio giorno');
    await click('Scegli data / orario');await fill('.modal input[type=date]',nextDay);await fill('.modal input[type=time]','09:05');
    await click('Continua');
    await until(`!document.querySelector('.placement-bar')`,'copia creata');
    assert((await q.one('SELECT count(*)::int n FROM appointments WHERE tenant_id=$1',[tenant.id])).n===2,'La copia non è indipendente');
    checks.push('riprogrammazione a cinque minuti, navigazione e copia');
    await fill('.agenda-toolbar input[type=date]',date);
    await until(`!!document.querySelector('.appt[data-appointment-id="${appt.id}"]')`,'ritorno a oggi');
    await api('POST','/api/admin/cash/open',{opening:50});
    await openAppointment('09:05');await click('Completa / checkout');
    await until(`!!document.querySelector('.checkout-drawer .pos')`,'checkout laterale');
    const incassa=await evaluate(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith('Incassa '))?.textContent.trim()`);
    await click(incassa);await until(`document.querySelector('.checkout-drawer').textContent.includes('Rimborso totale / parziale')`,'incasso registrato');
    await closePanel();await openAppointment('09:05');
    assert(!await evaluate(`[...document.querySelectorAll('.side-drawer button')].some(x=>x.textContent==='Riprogramma')`),'Completato ancora modificabile');
    await click('Dettaglio / rimborso');await until(`!!document.querySelector('.checkout-drawer .pos')`,'dettaglio transazione');
    await click('Rimborso totale / parziale');
    await fill('.modal:not(.side-drawer) textarea','Rimborso sintetico completo');
    await click('Conferma rimborso');await click('Registra rimborso');
    await until(`document.querySelector('.checkout-drawer').textContent.includes('Rimborsato')`,'rimborso registrato');
    await closePanel();
    assert((await api('GET',`/api/admin/appointments/${appt.id}`)).status==='confermato','Rimborso non riapre');
    checks.push('checkout, immutabilità dopo incasso e rimborso totale');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    await openAppointment('09:05',true);
    assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1`),'Layout mobile fuori schermo');
    await shot('gio-1b-mobile');await click('Non presentato');await click('Conferma cliente non presentato');
    await until(`document.querySelector('.appointment-panel').textContent.includes('Non presentato')`,'no-show');
    assert(!await evaluate(`[...document.querySelectorAll('.side-drawer button')].some(x=>x.textContent==='Riprogramma')`),'No-show modificabile');
    await closePanel();checks.push('touch mobile, layout e no-show definitivo');
    await api('POST','/api/auth/logout',{});await login('operator');
    await openAppointment('09:05',true);
    const operatorText=await evaluate(`document.querySelector('.side-drawer').textContent`);
    assert(!operatorText.includes('ui-check@example.invalid')&&!operatorText.includes('€')&&!operatorText.includes('Sensibilità sintetica da mostrare prima del servizio')&&!operatorText.includes('Preferisce appuntamenti nel pomeriggio'),'Dati finanziari, email o note profilo visibili a Individuale');
    await closePanel();await api('POST','/api/auth/logout',{});await login('base');
    await openAppointment('09:05',true);
    const baseText=await evaluate(`document.querySelector('.side-drawer').textContent`);
    assert(!baseText.includes('Cliente')&&!baseText.includes('+390000')&&!baseText.includes('€'),'Dati cliente visibili a Base');
    checks.push('accesso Individuale e Base con dati limitati');
    if(cashFixtures){
      await closePanel();await api('POST','/api/auth/logout',{});
      await send('Emulation.setDeviceMetricsOverride',{width:1365,height:900,deviceScaleFactor:1,mobile:false});
      await login('admin');await evaluate(`location.hash='#/cassa'`);
      await until(`[...document.querySelectorAll('button')].some(b=>b.textContent==='Versamento')`,'cassa aperta');
      async function field(text,value){
        assert(await evaluate(`(()=>{const modal=[...document.querySelectorAll('.modal')].at(-1);const label=[...modal.querySelectorAll('label.field')].find(l=>l.querySelector('span')?.textContent.startsWith(${JSON.stringify(text)}));const i=label?.querySelector('input,select,textarea');if(!i)return false;i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`),`Campo cassa non trovato: ${text}`);
      }
      async function pick(name){
        assert(await evaluate(`(()=>{const b=[...document.querySelectorAll('.modal .pick')].find(b=>b.querySelector('strong')?.textContent.startsWith(${JSON.stringify(name)}));if(!b)return false;b.click();return true;})()`),`Articolo non trovato: ${name}`);
      }
      const initialCash=(await api('GET','/api/admin/cash/session')).summary.expected_cents;
      await click('Versamento');await field('Importo','100');await field('Motivo','Fondo sintetico');
      await click('Registra movimento');await click('Conferma movimento');
      await until(`!document.querySelector('.modal')`,'movimento registrato');
      assert((await api('GET','/api/admin/cash/session')).summary.expected_cents===initialCash+10000,'Fondo non aggiornato');
      await click('Nuova vendita');await until(`!!document.querySelector('.checkout-drawer')`,'nuova vendita laterale');
      await click('Associa cliente');await fill('input[placeholder="Nome o telefono…"]','Cliente');
      await until(`!!document.querySelector('.modal .pick strong')`,'ricerca cliente');
      await pick('Cliente');await until(`!document.querySelector('input[placeholder="Nome o telefono…"]')&&[...document.querySelectorAll('.checkout-drawer button')].some(b=>b.textContent==='Cambia')`,'cliente associato');
      await click('Aggiungi al carrello · 0 righe');
      await pick('Taglio verifica');await click('Prodotti');await pick('Shampoo test');await click('Gift card');await pick('Gift card 25');
      await click('Pacchetti');await pick('Pacchetto prova');await click('Aggiungi selezionati (4)');
      await until(`document.querySelectorAll('.line-item').length===4`,'quattro righe nel carrello');
      await evaluate(`document.querySelector('button[aria-label="Modifica Shampoo test"]').click()`);
      await field('Prezzo unitario','15');await field('Quantità','2');await field('Tipo sconto','percent');await field('Sconto di riga','20');
      await field('Eseguito da',String(cashFixtures.second.id));await click('Salva riga');
      await until(`document.querySelector('.checkout-drawer').textContent.includes('24,00')`,'riga aggiornata');
      await evaluate(`document.querySelector('.checkout-adjustments').open=true`);
      await click('10%');await click('Applica sconti e note');
      await until(`[...document.querySelectorAll('button')].some(b=>b.textContent.replace(/\\s/g,'').includes('Incassa89,10'))`,'sconto sul totale');
      await fill('input[aria-label="Quota pagamento 1"]','40');await fill('input[aria-label="Contanti ricevuti 1"]','50');
      await click('Pagamento misto');await fill('select[aria-label="Metodo pagamento 2"]','giftcard');
      await fill('input[aria-label="Quota pagamento 2"]','10');await fill('input[aria-label="Codice gift card 2"]',cashFixtures.gift.code);
      await click('Pagamento misto');await shot('gio-1c-desktop');
      const sales=await api('GET',`/api/admin/sales?from=${date}&to=${date}`),current=sales.find(s=>s.status==='aperta');
      assert(current?.total_cents===8910,'Calcolo finale della nuova vendita errato');
      await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
      await send('Emulation.setTouchEmulationEnabled',{enabled:true});
      await evaluate(`document.querySelector('.payment-rows').scrollIntoView({block:'start'})`);
      assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.checkout-drawer').scrollWidth<=innerWidth`),'Checkout mobile fuori schermo');
      await shot('gio-1c-mobile');
      const payRect=await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s/g,'').includes('Incassa89,10'));b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
      await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[payRect]});await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await until(`!!document.querySelector('a[href*="receipt.pdf"]')`,'ricevuta dopo pagamento');
      const closed=await api('GET',`/api/admin/sales/${current.id}`);
      assert(closed.payments.length===3&&closed.payments.find(p=>p.method==='contanti').change_cents===1000,'Resto o misto errati');
      assert(await evaluate(`(async()=>{const r=await fetch(document.querySelector('a[href*="receipt.pdf"]').href);return r.ok&&r.headers.get('content-type')==='application/pdf';})()`),'Ricevuta PDF non disponibile');
      // Chiude il riepilogo dei codici emessi, non il checkout sottostante.
      await evaluate(`const all=[...document.querySelectorAll('.modal')];if(all.length>1)all.at(-1).querySelector('.modal-h button').click()`);
      await click('Invia ricevuta via email');await click('Invia ricevuta');
      await until(`[...document.querySelectorAll('#toasts .toast')].some(t=>t.textContent.includes('Email non configurata'))`,'avviso email non configurata');
      checks.push('nuova vendita laterale, selezione multipla, ricerca cliente, righe e sconti');
      checks.push('movimenti, tre metodi, resto, pagamento touch e ricevuta PDF senza invii reali');
    }
    await api('POST','/api/auth/logout',{});
    await login('admin');
    const exitAppt=await booking.createAppointment({tenant,date,time:'00:00',staffId:staff.id,serviceIds:[svc.id],customerId:customer.id,userId:owner.id,publicMode:false,status:'in_lavorazione'});
    await click('Aggiorna');await until(`!!document.querySelector('.appt[data-appointment-id="${exitAppt.id}"]')`,'appuntamento pronto per registrare l’uscita');
    await openAppointment('00:00',false,exitAppt.id);await click('Registra uscita');await click('Registra uscita');
    await until(`document.querySelector('.appointment-panel')?.textContent.includes('Uscita registrata il')`,'uscita registrata nel dettaglio');
    const exitSaved=await api('GET',`/api/admin/appointments/${exitAppt.id}`);
    assert(exitSaved.customer_departed_at&&exitSaved.status==='in_lavorazione','Uscita non registrata o stato appuntamento alterato');
    assert((await q.one('SELECT count(*)::int n FROM sales WHERE appointment_id=$1',[exitAppt.id])).n===0,'Registrazione uscita ha creato un incasso');
    assert(!await evaluate(`[...document.querySelectorAll('.side-drawer button')].some(b=>b.textContent==='Registra uscita')`),'Possibile registrare più volte l’uscita');
    checks.push('registrazione uscita senza chiusura appuntamento o incasso');
    if(process.env.RUN_AGENDA_UI_TEST==='1')await(await import('./check-agenda-ui.js')).checkAgendaUi({
      send,evaluate,until,click,fill,api,closePanel,q,tenant,staff,cashFixtures,date,U,checks,output:path.join(__dirname,'../screenshots'),assert});
    if(process.env.RUN_CUSTOMER_UI_TEST==='1')await(await import('./check-customer-ui.js')).checkCustomerUi({
      send,evaluate,until,click,fill,api,q,tenant,U,checks,output:path.join(__dirname,'../screenshots'),assert});
    await(await import('./check-auth-ui.js')).checkPasswordUi({send,evaluate,until,click,fill,api,closePanel,login,passwords,U,checks,assert});
    assert(!exceptions.length,`Errori JavaScript: ${exceptions.join('; ')}`);
    console.log(JSON.stringify({ok:true,checks,screenshots:['screenshots/gio-1b-desktop.jpg','screenshots/gio-1b-mobile.jpg',
      ...(cashFixtures?['screenshots/gio-1c-desktop.jpg','screenshots/gio-1c-mobile.jpg']:[]),
      ...(process.env.RUN_AGENDA_UI_TEST==='1'?['screenshots/gio-1a-desktop.jpg','screenshots/gio-1a-mobile.jpg']:[])],database:'ROLLBACK'},null,2));
  }finally{
    ws?.close();chrome?.kill('SIGTERM');
    server.closeAllConnections?.();await new Promise(r=>server.close(()=>r()));
    await txQueue;await sqlQueue;Object.assign(db,saved);Object.assign(hooks,originalHooks);notifications.providers=originalProviders;
    await client.query('ROLLBACK');client.release();await db.pool.end();
    if(profile)await fs.rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200});
  }
}
main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
