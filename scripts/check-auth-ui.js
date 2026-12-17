// Eseguito soltanto dal collaudo transazionale con utenti e password sintetici.
// Non usa né cambia ADMIN_PASSWORD o credenziali appartenenti al salone.
export async function checkPasswordUi({send,evaluate,until,click,fill,api,closePanel,login,passwords,U,checks,assert}){
  if(await evaluate(`!!document.querySelector('.side-drawer')`))await closePanel();
  await send('Emulation.setDeviceMetricsOverride',{width:1365,height:900,deviceScaleFactor:1,mobile:false});
  for(const role of ['admin','operator','base']){
    await api('POST','/api/auth/logout',{});
    await login(role);
    const previous=passwords[role],replacement=U.token(24);
    const cookies=await send('Network.getCookies',{urls:['http://127.0.0.1:22550/admin']});
    const oldSession=cookies.cookies.find(c=>c.name==='pa_sid');
    assert(!!oldSession,'Sessione sintetica non trovata');
    await evaluate(`document.querySelector('button[aria-label="Menu utente"]').click()`);
    await click('Cambia password');
    await until(`document.querySelectorAll('.modal input[type=password]').length===3`,'modulo cambio password');
    assert(await evaluate(`[...document.querySelectorAll('.modal-f button')].at(-1).disabled`),'Salva password abilitato senza modifiche');
    await fill('.modal input[autocomplete="current-password"]',previous);
    await fill('.modal .modal-b label:nth-child(2) input',replacement);
    await fill('.modal .modal-b label:nth-child(3) input',replacement);
    await click('Salva');
    await until(`!!document.querySelector('.login form input[type=password]')&&!document.querySelector('.nav')&&!document.querySelector('.modal')`,'ritorno visibile al login dopo cambio password');
    assert(await evaluate(`document.querySelector('#toasts')?.textContent.includes('Password aggiornata: accedi di nuovo')`),'Conferma visibile cambio password assente');
    assert(await evaluate(`(async()=>{const lib=await import('/admin/assets/lib.js');const r=await fetch('/api/auth/me');return lib.state.me===null&&r.status===401;})()`),'Stato autenticato conservato dopo cambio password');
    await fill('.login input[type=password]',previous);
    await click('Accedi');
    await until(`!document.querySelector('.nav')&&document.querySelector('.login form .alert.err')?.style.display==='block'&&!!document.querySelector('.login form .alert.err')?.textContent.trim()`,'rifiuto visibile vecchia password');
    passwords[role]=replacement;
    await fill('.login input[type=password]',replacement);
    await click('Accedi');
    await until(`!!document.querySelector('.nav')`,'accesso riuscito con nuova password');
    assert((await api('GET','/api/auth/me')).user.username===`ui-${role}`,'Accesso a utente diverso dopo cambio password');
    const replay=await fetch('http://127.0.0.1:22550/api/auth/me',{headers:{Cookie:`pa_sid=${oldSession.value}`}});
    assert(replay.status===401,'Vecchia sessione ancora valida dopo il nuovo accesso');
    await replay.arrayBuffer();
    await evaluate(`document.querySelector('button[aria-label="Menu utente"]').click()`);
    await click('Esci');
    await until(`!!document.querySelector('.login form input[type=password]')&&!document.querySelector('.nav')`,'uscita visibile dal menu utente');
  }
  checks.push('cambio password Proprietario/Individuale/Base, ritorno visibile al login, nuova password valida e vecchie credenziali/sessioni respinte');
}
