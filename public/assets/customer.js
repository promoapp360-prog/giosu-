(function () {
  'use strict';
  var root=document.getElementById('customer-root'),dialog=document.getElementById('customer-dialog'),feedback=document.getElementById('customer-feedback');
  var me={authenticated:false},appointments=[],tab='future',screen='login',pending=null,seq=0;
  var labels={in_attesa:'In attesa di conferma',confermato:'Confermato',arrivato:'Arrivato',in_lavorazione:'In lavorazione',completato:'Completato',cancellato:'Annullato',assente:'Non presentato'};
  function h(tag,p) {var n=document.createElement(tag);Object.keys(p||{}).forEach(function(k){var v=p[k];if(k==='text')n.textContent=v;else if(k==='class')n.className=v;else if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else if(v!==false&&v!==null&&v!==undefined)n.setAttribute(k,v===true?'':v);});Array.prototype.slice.call(arguments,2).flat().forEach(function(c){if(c)n.append(c);});return n;}
  async function api(method,path,body){var r=await fetch('/api/customer'+path,{method:method,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Requested-With':'PromoApp'},body:body===undefined?undefined:JSON.stringify(body)}),d=await r.json();if(!r.ok){if(r.status===401&&path.startsWith('/appointments')){me={authenticated:false,email_ready:me.email_ready};appointments=[];screen='login';pending=null;if(dialog.open)close();render();}throw new Error(d.error||'Operazione non riuscita');}return d;}
  function tell(text,error){feedback.className='feedback'+(error?' error':'');feedback.textContent=text;feedback.setAttribute('role',error?'alert':'status');if(error&&dialog.open){var p=dialog.querySelector('.dialog-error');if(!p){p=h('p',{class:'error-text dialog-error',role:'alert'});dialog.append(p);}p.textContent=text;}}
  function button(text,fn,secondary){var b=h('button',{type:'button',class:'btn'+(secondary?' secondary':''),text:text});b.onclick=async function(){b.disabled=true;try{await fn();}catch(e){tell(e.message,true);}finally{b.disabled=false;}};return b;}
  function linkButton(text,view){return h('button',{type:'button',class:'text-button',text:text,onclick:function(){screen=view;pending=null;render();}});}
  function field(name,label,type,required,value){return h('label',{text:label},h('input',{name:name,type:type||'text',required:!!required,value:value||'',maxlength:type==='password'?128:200,autocomplete:type==='password'?(screen==='login'?'current-password':'new-password'):name==='email'?'email':'off'}));}
  function form(fields,label,submit,disabled){var error=h('p',{class:'error-text',role:'alert'}),save=h('button',{type:'submit',class:'btn',text:label,disabled:!!disabled}),f=h('form',{class:'client-form'},fields,error,save);
    f.onsubmit=async function(e){e.preventDefault();if(save.disabled||!f.reportValidity())return;save.disabled=true;error.textContent='';try{await submit(Object.fromEntries(new FormData(f)));}catch(err){error.textContent=err.message;}finally{save.disabled=!!disabled;}};return f;}
  function privacy(){return h('label',{class:'check'},h('input',{name:'consent_privacy',type:'checkbox',required:true}),h('span',null,'Ho letto e accetto l’',h('a',{href:'/privacy',target:'_blank',rel:'noopener',text:'informativa privacy'})));}
  function close(){seq++;dialog.close();dialog.replaceChildren();}
  function modal(title,body){seq++;dialog.replaceChildren(h('div',{class:'dialog-head'},h('h2',{id:'customer-dialog-title',text:title}),button('Chiudi',close,true)),body);if(!dialog.open)dialog.showModal();}
  function day(date){return new Intl.DateTimeFormat('it-IT',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));}
  function money(c){return new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(c/100);}
  async function load(){me=await api('GET','/me');appointments=me.authenticated?(await api('GET','/appointments')).appointments:[];if(screen==='guest'&&appointments.some(function(a){return a.reference===new URLSearchParams(location.hash.slice(1)).get('reference');}))screen='login';render();}
  function verifyForm(purpose){
    var fields=[field('code','Codice di 8 cifre ricevuto via email','text',true)];
    fields[0].querySelector('input').setAttribute('inputmode','numeric');fields[0].querySelector('input').setAttribute('pattern','[0-9]{8}');fields[0].querySelector('input').setAttribute('autocomplete','one-time-code');
    if(purpose==='reset'){fields.push(field('password','Nuova password · almeno 10 caratteri','password',true));var p=fields[1].querySelector('input');p.minLength=10;p.autocomplete='new-password';}
    return form(fields,purpose==='reset'?'Aggiorna password':'Conferma codice',async function(b){
      b.challenge_id=pending.id;
      await api('POST',purpose==='register'?'/verify-email':purpose==='reset'?'/password/reset':'/guest/verify',b);
      pending=null;history.replaceState(null,'',location.pathname);
      if(purpose==='reset'){screen='login';await load();tell('Password aggiornata. Accedi con la nuova password.');}
      else {screen='login';await load();tell(purpose==='register'?'Email verificata. Benvenuto nella tua area clienti.':'Codice verificato. Ora puoi gestire la prenotazione.');}
    });
  }
  function guestForm(){return form([field('email','Email usata per la prenotazione','email',true),field('reference','Riferimento prenotazione','text',true,new URLSearchParams(location.hash.slice(1)).get('reference'))],
    'Richiedi un codice',async function(b){var r=await api('POST','/guest/request',b);pending={purpose:'booking',id:r.challenge_id};render();tell(r.message);},!me.email_ready);}
  function render(){
    root.setAttribute('aria-busy','false');root.replaceChildren();
    if(pending){
      root.append(h('section',{class:'welcome'},h('p',{class:'eyebrow',text:'VERIFICA EMAIL'}),h('h1',{text:pending.purpose==='reset'?'Imposta una nuova password':'Controlla la tua email'}),h('p',{class:'lead',text:'Inserisci il codice riservato. Scade dopo 15 minuti, vale una sola volta e consente al massimo cinque tentativi.'})),
        h('section',{class:'card'},verifyForm(pending.purpose),h('div',{class:'links'},linkButton('Richiedi un nuovo codice',pending.purpose==='booking'?'guest':pending.purpose==='reset'?'reset':'register'),linkButton('Torna all’accesso','login'))));return;
    }
    if(!me.email_ready)root.append(h('p',{class:'notice',role:'status',text:'Gmail non è ancora collegato al salone. Registrazione, recupero password e invio dei codici saranno disponibili dopo la configurazione. Gli account già verificati possono accedere.'}));
    if(!me.authenticated||screen==='guest'){
      root.append(h('section',{class:'welcome'},h('p',{class:'eyebrow',text:'UNO SPAZIO SOLO PER TE'}),h('h1',{text:screen==='register'?'Crea il tuo account':screen==='reset'?'Recupera la password':screen==='guest'?'Gestisci una prenotazione':'La tua area clienti'}),h('p',{class:'lead',text:'Accedi ai tuoi appuntamenti oppure gestisci una prenotazione senza registrazione con il codice ricevuto via email.'})));
      var fields,content;
      if(screen==='register'){
        fields=[field('first_name','Nome','text',true),field('last_name','Cognome','text',true),field('email','Email','email',true),field('phone','Telefono (facoltativo)','tel'),field('password','Password · almeno 10 caratteri','password',true),privacy()];
        fields[4].querySelector('input').minLength=10;
        content=form(fields,'Registrati e ricevi il codice',async function(b){var r=await api('POST','/register',b);pending={purpose:'register',id:r.challenge_id};render();tell(r.message);},!me.email_ready);
      }else if(screen==='reset')content=form([field('email','La tua email','email',true)],'Invia codice di recupero',async function(b){var r=await api('POST','/password/request',b);pending={purpose:'reset',id:r.challenge_id};render();tell(r.message);},!me.email_ready);
      else if(screen==='guest')content=guestForm();
      else content=form([field('email','Email','email',true),field('password','Password','password',true)],'Accedi',async function(b){await api('POST','/login',b);screen='login';await load();});
      root.append(h('div',{class:'entry-grid'},h('section',{class:'card'},h('h2',{text:screen==='register'?'Registrazione':screen==='reset'?'Recupero password':screen==='guest'?'Email e riferimento':'Accedi con il tuo account'}),content,
        h('div',{class:'links'},screen!=='login'?linkButton('Torna all’accesso','login'):null,linkButton('Registrati','register'),linkButton('Password dimenticata?','reset'),me.authenticated?button('Torna ai miei appuntamenti',function(){screen='login';render();},true):null)),
        h('section',{class:'card'},h('h2',{text:'Hai prenotato senza account?'}),h('p',{text:'Puoi consultare, spostare o annullare quel singolo appuntamento usando il codice inviato alla tua email. Se il codice è scaduto, richiedine uno nuovo con email e riferimento.'}),button('Usa il codice della prenotazione',function(){screen='guest';render();},true),
          h('p',{class:'muted',text:'Vuoi fissare un nuovo appuntamento? Non è necessario registrarsi.'}),h('a',{class:'btn secondary',href:'/prenota',text:'Prenota senza registrazione'}))));return;
    }
    var future=appointments.filter(function(a){return !['cancellato','assente','completato'].includes(a.status)&&a.starts_at>new Date().toISOString();});
    var list=appointments.filter(function(a){return tab==='future'?future.includes(a):!future.includes(a);});
    list.sort(function(a,b){return tab==='future'?a.starts_at.localeCompare(b.starts_at):b.starts_at.localeCompare(a.starts_at);});
    root.append(h('section',{class:'portal-heading'},h('div',null,h('p',{class:'eyebrow',text:me.mode==='guest'?'ACCESSO RISERVATO ALLA PRENOTAZIONE':'BENVENUTO, '+me.profile.first_name}),h('h1',{text:'I miei appuntamenti'}),h('p',{class:'muted',text:me.profile.email})),
      h('div',{class:'actions'},h('a',{href:'/prenota',class:'btn',text:'Prenota un appuntamento'}),button('Esci',async function(){await api('POST','/logout',{});await load();},true))),
      h('nav',{class:'appointment-tabs','aria-label':'Filtra appuntamenti'},['future','past'].map(function(v){return h('button',{type:'button','aria-pressed':String(tab===v),text:v==='future'?'Prossimi ('+future.length+')':'Storico ('+(appointments.length-future.length)+')',onclick:function(){tab=v;render();}});})),
      list.length?h('div',{class:'appointments'},list.map(function(a){var date=new Date(a.date+'T12:00:00Z');return h('article',{class:'appointment-card','data-appointment':a.id},
        h('div',{class:'date-stamp','aria-hidden':'true'},h('strong',{text:String(date.getUTCDate())}),h('span',{text:new Intl.DateTimeFormat('it-IT',{month:'short',timeZone:'UTC'}).format(date)})),
        h('div',{class:'appointment-main'},h('span',{class:'status '+a.status,text:labels[a.status]||a.status}),h('h2',{text:a.services.map(function(s){return s.name;}).join(' + ')}),h('p',{text:day(a.date)+' · '+a.time}),h('p',{class:'muted',text:(a.staff||'Salone')+' · Rif. '+a.reference})),
        h('div',{class:'appointment-actions'},h('span',{text:money(a.total_cents)}),button('Vedi dettagli',function(){details(a);},true)));})):
      h('section',{class:'empty-state'},h('h2',{text:'Nessun appuntamento da mostrare'}),h('p',{text:'Le nuove prenotazioni effettuate mentre sei connesso compariranno qui. Non colleghiamo automaticamente le vecchie schede soltanto in base a nome o telefono.'})),
      h('div',{class:'links'},linkButton('Aggiungi una prenotazione con il codice','guest')));
  }
  function summary(a){return h('div',{class:'appointment-summary'},h('h3',{text:a.services.map(function(s){return s.name;}).join(' + ')}),h('p',{text:day(a.date)+' · '+a.time}),h('p',{text:a.staff||'Salone'}),h('p',{text:money(a.total_cents)+' · '+(labels[a.status]||a.status)}),h('p',{text:'Riferimento: '+a.reference}));}
  function details(a){
    var body=h('div',null,summary(a));
    if(a.editable)body.append(h('div',{class:'actions'},a.can_reschedule?button('Sposta appuntamento',function(){move(a);}):h('p',{class:'muted',text:'Per spostare questo appuntamento con più assegnazioni contatta il salone.'}),button('Annulla appuntamento',function(){
      modal('Conferma annullamento',h('div',null,summary(a),h('p',{text:'Vuoi annullare questo appuntamento? Il posto sarà liberato nel calendario del salone.'}),button('Conferma annullamento',async function(){await api('POST','/appointments/'+a.id+'/cancel',{version:a.version});close();await load();tell('Appuntamento annullato.');})));
    },true)));
    else body.append(h('p',{class:'muted',text:'Questo appuntamento non è più modificabile online. Contatta il salone per assistenza.'}));
    modal('Dettagli appuntamento',body);
  }
  function move(a){
    var input=h('input',{type:'date',name:'date',required:true,value:a.date}),slots=h('div',{class:'slot-area','aria-live':'polite'}),selected=null;
    var f=form([h('label',{text:'Scegli una nuova data'},input),h('fieldset',null,h('legend',{text:'Orari disponibili'}),slots)],'Conferma spostamento',async function(b){
      if(!selected)throw new Error('Scegli un orario disponibile');await api('POST','/appointments/'+a.id+'/move',{date:b.date,time:selected,version:a.version});close();await load();tell('Appuntamento spostato.');
    });
    async function times(){var request=++seq;selected=null;slots.replaceChildren(h('p',{text:'Cerco gli orari…'}));try{var data=await api('GET','/appointments/'+a.id+'/availability?date='+encodeURIComponent(input.value));if(request!==seq||!dialog.open)return;slots.replaceChildren();if(!data.slots.length)slots.append(h('p',{text:'Nessun orario disponibile. Scegli un’altra data.'}));data.slots.forEach(function(s){slots.append(h('button',{type:'button',class:'slot','aria-pressed':'false',text:s.time,onclick:function(e){slots.querySelectorAll('button').forEach(function(b){b.setAttribute('aria-pressed','false');});e.currentTarget.setAttribute('aria-pressed','true');selected=s.time;}}));});}catch(e){if(request===seq)slots.replaceChildren(h('p',{class:'error-text',text:e.message}));}}
    input.onchange=times;modal('Sposta appuntamento',f);times();
  }
  dialog.addEventListener('close',function(){seq++;});
  window.addEventListener('pageshow',function(e){if(e.persisted)load().catch(function(err){tell(err.message,true);});});
  function readHash(){
    var hash=new URLSearchParams(location.hash.slice(1));pending=null;
    if(hash.get('verify')&&/^[\w-]{32}$/.test(hash.get('verify')))pending={purpose:['register','reset','booking'].includes(hash.get('purpose'))?hash.get('purpose'):'booking',id:hash.get('verify')};
    else screen=hash.get('reference')?'guest':'login';
  }
  window.addEventListener('hashchange',function(){readHash();load().catch(function(e){tell(e.message,true);});});
  readHash();
  load().catch(function(e){root.setAttribute('aria-busy','false');root.replaceChildren(h('p',{class:'error-text',role:'alert',text:'Area clienti non disponibile: '+e.message}),button('Riprova',load));});
})();
