import { h, icon, api, get, post, state, can, toast, toastErr, pref, modal, busy,invalidate,button,closePanels,confirmChanges,hasChanges,confirmDialog } from './lib.js';
import {quickSearch,activityPanel,shortcutHelp} from './shell-tools.js';

const PAGES = [
  { path: 'dashboard', label: 'Dashboard', icon: 'home', perm: 'dashboard.view', mod: () => import('./pages/dashboard.js') },
  { path: 'agenda', label: 'Agenda', icon: 'calendar', perm: 'agenda.view', mod: () => import('./pages/agenda.js') },
  { path: 'clienti', label: 'Clienti', icon: 'users', perm: 'clients.view', mod: () => import('./pages/clients.js') },
  { path: 'cassa', label: 'Cassa', icon: 'cash', perm: 'cash.use', module: 'cash', mod: () => import('./pages/cash.js') },
  { sep: 'Gestione' },
  { path: 'servizi', label: 'Servizi e listino', icon: 'scissors', perm: 'services.manage', mod: () => import('./pages/services.js') },
  { path: 'staff', label: 'Staff e turni', icon: 'user', perm: 'staff.manage', mod: () => import('./pages/staff.js') },
  { path: 'magazzino', label: 'Magazzino', icon: 'box', perm: ['inventory.manage', 'inventory.view'], module: 'inventory', mod: () => import('./pages/inventory.js') },
  { path: 'marketing', label: 'Promo e fedeltà', icon: 'tag', perm: 'marketing.manage', module: 'marketing', mod: () => import('./pages/marketing.js') },
  { path: 'attesa', label: 'Lista d’attesa', icon: 'clock', perm: 'waitlist.manage', module: 'waitlist', mod: () => import('./pages/waitlist.js') },
  { path: 'notifiche', label: 'Messaggi', icon: 'bell', perm: 'notifications.manage', module: 'notifications', mod: () => import('./pages/notifications.js') },
  { path: 'report', label: 'Report', icon: 'chart', perm: 'cash.reports', mod: () => import('./pages/reports.js') },
  { sep: 'Configurazione' },
  { path:'configurazione',label:'Configurazione guidata',icon:'settings',perm:'settings.manage',mod:()=>import('./pages/setup.js')},
  { path: 'sito', label: 'Sito pubblico', icon: 'globe', perm: 'site.manage', mod: () => import('./pages/site.js') },
  { path: 'impostazioni', label: 'Impostazioni', icon: 'settings', perm: ['settings.manage', 'settings.hours'], mod: () => import('./pages/settings.js') },
];
const visible = p => !p.sep && (Array.isArray(p.perm) ? p.perm.some(can) : can(p.perm)) && (!p.module || state.tenant.modules[p.module] !== false);

const app = document.getElementById('app');
let current = null,activeHash='',navigation=0,currentPage='';

function applyTheme() {
  const t = pref('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = t;
}
applyTheme();

async function boot() {
  try {
    const me = await api('GET', '/api/auth/me', undefined, { noAuthRedirect: true });
    if(state.me?.id!==me.user.id||state.me?.role!==me.user.role)invalidate();
    Object.assign(state, { me: me.user, perms: me.permissions, tenant: me.tenant, providers: me.providers });
    document.title = `Gestionale · ${me.tenant.name}`;
    startStream();
    route();
  } catch (e) {
    if (e.status === 401) return renderLogin();
    app.innerHTML = ''; app.appendChild(h('div', { class: 'login' }, h('div', { class: 'card' }, h('h1', { text: 'Errore' }), h('p', { text: e.message }), h('button', { class: 'btn primary', onclick: boot }, 'Riprova'))));
  }
}

function renderLogin() {
  document.body.classList.remove('page-agenda');
  invalidate();
  state.me = null;
  if (location.hash !== '#/login') history.replaceState(null, '', '#/login');
  app.innerHTML = '';
  const p = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = h('div', { class: 'alert err', style: { display: 'none' } });
  const btn = h('button', { class: 'btn primary', type: 'submit', style: { width: '100%', padding: '11px' } }, 'Accedi');
  const f = h('form', { class: 'stack' }, h('label', { class: 'field' }, h('span', { text: 'Password' }), p), err, btn);
  f.addEventListener('submit', async e => {
    e.preventDefault(); btn.disabled = true; err.style.display = 'none';
    try { await api('POST', '/api/auth/login', { password: p.value }, { noAuthRedirect: true }); location.hash = '#/dashboard'; await boot(); }
    catch (x) { err.textContent = x.message; err.style.display = 'block'; } finally { btn.disabled = false; }
  });
  app.appendChild(h('div', { class: 'login' }, h('div', { class: 'card' }, h('img', { src: '/assets/gio/logo-tile.png?v=1', alt: 'Giò Parrucchieri', style: { width: '128px', height: '128px', marginBottom: '14px', borderRadius: '16px' } }), h('h1', { text: 'Area riservata' }), h('p', { class: 'muted', text: "Giò Parrucchieri · Sant'Agnello · Meta" }), f,
    h('p', { class: 'small muted', style: { marginTop: '18px', textAlign: 'center' } }, 'PromoApp · ', h('a', { href: '/' }, 'vai al sito')))));
  setTimeout(() => p.focus(), 50);
}

function shell(page) {
  const agendaPage=page.path==='agenda',initialFocus=agendaPage&&pref('agenda_focus')!==false;
  document.body.classList.toggle('page-agenda', agendaPage);
  const shellEl=h('div',{class:`shell${initialFocus?' agenda-focus':''}`});
  const nav = h('nav', { class: 'nav', 'aria-label': 'Menu' });
  let sepPending = null;
  for (const p of PAGES) {
    if (p.sep) { sepPending = p.sep; continue; }
    if (!visible(p)) continue;
    if (sepPending) { nav.appendChild(h('div', { class: 'sep', text: sepPending })); sepPending = null; }
    nav.appendChild(h('a', { href: `#/${p.path}`, class: page.path === p.path ? 'on' : '' }, icon(p.icon), p.label));
  }
  const side = h('aside', { class: 'side' },
    h('div', { class: 'brand' }, h('div', { class: 'logo' }, h('img', { src: '/assets/gio/logo-tile.png?v=1', alt: '' })), h('div', null, h('b', { text: state.tenant.name }), h('small', { text: 'Gestionale PromoApp' }))),
    nav,
    h('div', { class: 'foot' },
      h('div', { class: 'userbox' }, h('div', { class: 'avatar', text: (state.me.display_name || state.me.username).slice(0, 1).toUpperCase() }),
        h('div', null, h('div', { style: { fontWeight: 600 }, text: state.me.display_name || state.me.username }), h('div', { class: 'small muted', text: state.me.role_label }))),
      h('a', { class: 'btn ghost', href: '/', target: '_blank' }, icon('external'), 'Vedi il sito'),
      h('button', { class: 'btn ghost', onclick: () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; pref('theme', t); applyTheme(); } }, icon('moon'), 'Tema chiaro/scuro'),
      h('button', { class: 'btn ghost', onclick: changePassword }, icon('settings'), 'Cambia password'),
      h('button', { class: 'btn ghost', onclick: logout }, icon('logout'), 'Esci')));
  const titleEl = h('h1', { text: page.label });
  const actions = h('div', { class: 'row' });
  const content = h('div', { class: 'content' });
  const mob = h('nav', { class: 'mobile-nav' }, PAGES.filter(p => visible(p) && ['dashboard', 'agenda', 'clienti', 'cassa'].includes(p.path)).map(p =>
    h('a', { href: `#/${p.path}`, class: page.path === p.path ? 'on' : '' }, icon(p.icon), p.label)), h('button', { onclick: () => side.classList.toggle('open') }, icon('menu'), 'Menu'));
  side.addEventListener('click', e => { if (e.target.closest('a')) side.classList.remove('open'); });
  let focusToggle=null,edgeReveal=null;
  if(agendaPage){
    const updateFocusButton=()=>{
      const focused=shellEl.classList.contains('agenda-focus');
      focusToggle.setAttribute('aria-label',focused?'Mostra menu laterale':'Nascondi menu laterale');
      focusToggle.title=focused?'Mostra menu laterale':'Nascondi menu laterale';
      focusToggle.setAttribute('aria-pressed',String(focused));
    };
    focusToggle=h('button',{class:'btn icon agenda-focus-toggle',onclick:()=>{
      const focused=shellEl.classList.toggle('agenda-focus');pref('agenda_focus',focused);side.classList.remove('edge-open');updateFocusButton();
    }},icon('menu'));
    edgeReveal=h('button',{class:'agenda-edge-reveal','aria-label':'Mostra menu laterale',title:'Mostra menu',
      onmouseenter:()=>side.classList.add('edge-open'),onfocus:()=>side.classList.add('edge-open'),
      onclick:()=>side.classList.add('edge-open')},icon('menu'));
    side.addEventListener('pointerleave',e=>{
      if(shellEl.classList.contains('agenda-focus')&&!side.contains(document.activeElement))side.classList.remove('edge-open');
    });
    side.addEventListener('keydown',e=>{if(e.key==='Escape'){side.classList.remove('edge-open','open');focusToggle.focus();}});
    side.addEventListener('focusout',e=>{if(!side.contains(e.relatedTarget))side.classList.remove('edge-open');});
    updateFocusButton();
  }
  const main = h('div', { class: 'main' },
    state.tenant.is_demo ? h('div', { class: 'demo-banner' }, h('span', { text: 'Sono presenti dati dimostrativi (clienti e appuntamenti di prova).' }), can('settings.manage') ? h('a', { href: '#/impostazioni/demo' }, 'Gestisci') : null) : null,
    h('header', { class: 'topbar' }, h('div', { class: 'title' }, titleEl),
      h('div',{class:'shell-tools row'},focusToggle,h('button',{class:'btn icon','aria-label':'Ricerca rapida',title:'Ricerca rapida',onclick:()=>quickSearch(PAGES.filter(visible))},icon('search')),
        h('button',{class:'btn icon','aria-label':'Notifiche',title:'Notifiche',onclick:async()=>{try{await activityPanel();}catch(e){toastErr(e);}}},icon('bell')),
        h('button',{class:'btn icon','aria-label':'Menu utente',title:'Menu utente',onclick:userMenu},icon('user'))),actions), content);
  shellEl.append(side,main);
  if(edgeReveal)shellEl.append(edgeReveal);
  app.innerHTML = '';
  app.appendChild(shellEl);
  app.appendChild(mob);
  return { content, actions, setTitle: t => { titleEl.textContent = t; } };
}

async function route() {
  if (!state.me) return;
  const n=++navigation;
  const hash = location.hash.replace(/^#\/?/, '') || 'dashboard';
  if (hash === 'login') { location.hash = '#/dashboard'; return; }
  const [path, ...rest] = hash.split('/');
  const page = PAGES.find(p => p.path === path && visible(p)) || PAGES.find(visible);
  if(current){
    if(!await leavePage()){if(n===navigation)history.replaceState(null,'',activeHash);return;}
    if(n!==navigation)return;
  }
  if (current && current.destroy) { try { current.destroy(); } catch { /* */ } }
  current=null;activeHash=location.hash;currentPage=page.path;
  const ui = shell(page);
  ui.content.appendChild(h('div', { class: 'loading' }, h('span', { class: 'spinner' })));
  try {
    const mod = await page.mod();
    if(n!==navigation)return;
    ui.content.innerHTML = '';
    const loaded=(await mod.default({ ...ui, params: rest.map(decodeURIComponent) }))||{};
    if(n!==navigation){loaded.destroy?.();return;}current=loaded;
  } catch (e) {
    ui.content.innerHTML = '';
    ui.content.appendChild(h('div', { class: 'alert err', text: e.message }));
    toastErr(e);
  }
}

async function leavePage(){
  if(document.querySelector('button[aria-busy=true]')){toast('Attendi il salvataggio in corso');return false;}
  if(current?.canLeave&&!await current.canLeave())return false;
  if(!await closePanels())return false;
  return confirmChanges(app);
}
async function logout() {if(!await leavePage())return;try { await post('/api/auth/logout'); } catch { /* */ }current?.destroy?.();current=null;es?.close();es=null; state.me = null; renderLogin(); }
function userMenu(){
  let m;const choose=fn=>async()=>{await m.close();await fn();};
  m=modal({title:state.me.display_name||state.me.username,size:'narrow',body:h('div',{class:'stack'},h('p',{class:'muted',text:state.me.role_label}),
    button('Tasti scelta rapida',choose(shortcutHelp)),can('settings.manage')?button('Configurazione guidata',choose(()=>{location.hash='#/configurazione';})):null,
    button('Cambia password',choose(changePassword)),button('Esci',choose(logout)))});
}

function changePassword() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const save = h('button', { class: 'btn primary' }, 'Salva');
  let saved=false;save.disabled=true;const dirty=()=>!saved&&!!(cur.value||n1.value||n2.value);
  for(const input of [cur,n1,n2])input.addEventListener('input',()=>{save.disabled=!dirty();});
  const m = modal({ title: 'Cambia password', size: 'narrow', body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', { text: 'Password attuale' }), cur),
    h('label', { class: 'field' }, h('span', { text: 'Nuova password' }), n1), h('label', { class: 'field' }, h('span', { text: 'Ripeti nuova password' }), n2)), footer: [save],beforeClose:()=>!dirty()||confirmDialog('Esci senza salvare?',{ok:'Esci senza salvare',danger:true}) });
  save.addEventListener('click', busy(save, async () => {
    if (n1.value !== n2.value) throw new Error('Le password non coincidono');
    await post('/api/auth/password', { current: cur.value, password: n1.value });
    saved=true;await m.close();current?.destroy?.();current=null;es?.close();es=null;state.me=null;toast('Password aggiornata: accedi di nuovo', 'ok'); renderLogin();
  }));
}

// Avviso nel gestionale per ogni nuova prenotazione online: resta a schermo finché non viene chiuso
// e, se il dispositivo lo consente, compare anche come notifica di sistema.
function onlineBookingAlert(d) {
  const when = d.date ? `${d.date.split('-').reverse().join('/')}${d.time ? ' alle ' + d.time : ''}` : '';
  const text = `Nuova prenotazione online${when ? ' · ' + when : ''}`;
  const open = () => { if (d.date) location.hash = `#/agenda/${d.date}`; box.remove(); };
  const box = h('div', { class: 'toast online-booking', role: 'alert' },
    h('button', { type: 'button', class: 'online-booking-open', onclick: open }, h('strong', { text }), h('span', { text: ' · Apri in agenda' })),
    h('button', { type: 'button', class: 'online-booking-close', 'aria-label': 'Chiudi avviso', onclick: () => box.remove() }, '×'));
  document.getElementById('toasts')?.appendChild(box);
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const options = { body: when ? `Appuntamento del ${when}` : 'Apri l’agenda per vederla', tag: `online-${d.id || ''}` };
    if (navigator.serviceWorker?.controller) navigator.serviceWorker.ready.then(r => r.showNotification('Nuova prenotazione online', options)).catch(() => {});
    else new Notification('Nuova prenotazione online', options);
  } catch { /* notifiche di sistema non disponibili */ }
}

// Aggiornamenti in tempo reale (SSE) + rete di sicurezza col polling nelle pagine
let es;
function startStream() {
  if (es || !can('agenda.view')) return;
  try {
    es = new EventSource('/api/admin/stream');
    for (const type of ['appointments', 'cash', 'waitlist']) es.addEventListener(type, ev => {
      const detail = JSON.parse(ev.data || '{}');
      window.dispatchEvent(new CustomEvent('pa:' + type, { detail }));
      if (type === 'appointments' && detail.kind === 'created' && detail.source === 'online') onlineBookingAlert(detail);
    });
    es.onerror = () => { /* il browser riconnette automaticamente */ };
  } catch { /* SSE non disponibile */ }
}

window.addEventListener('hashchange', () => { if (state.me) route(); else if (location.hash !== '#/login') boot(); });
document.addEventListener('keydown',e=>{
  if(!state.me||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('.modal')||e.target.closest?.('input,textarea,select,[contenteditable=true]'))return;
  if(e.key==='/'||e.key.toLowerCase()==='s'){e.preventDefault();quickSearch(PAGES.filter(visible));}
  else if(e.key==='?'){e.preventDefault();shortcutHelp();}
  else if(currentPage!=='agenda'&&(can('agenda.edit')||can('agenda.own'))&&['a','b','m'].includes(e.key.toLowerCase())){
    e.preventDefault();location.hash=`#/agenda/${new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}/${{a:'nuovo',b:'blocco',m:'multipli'}[e.key.toLowerCase()]}`;
  }
});
window.addEventListener('beforeunload',e=>{if(state.me&&(hasChanges(document))){e.preventDefault();e.returnValue='';}});
const installButton = document.getElementById('pwa-install');
let installPrompt = null;
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
const ua=window.navigator.userAgent;
const isIos = /iphone|ipad|ipod/i.test(ua)||(window.navigator.platform==='MacIntel'&&window.navigator.maxTouchPoints>1);
const isAndroid=/android/i.test(ua);
if (installButton && (isIos||isAndroid) && !isStandalone) installButton.hidden = false;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  if (installButton && !isStandalone) installButton.hidden = false;
});
if (installButton) installButton.addEventListener('click', async () => {
  if (!installPrompt) {
    window.alert(isIos
      ? 'Su iPhone o iPad: apri il menu Condividi di Safari e scegli “Aggiungi alla schermata Home”.'
      : isAndroid
        ? 'Su Android: apri il menu ⋮ del browser e scegli “Installa app” oppure “Aggiungi a schermata Home”.'
        : 'Apri il menu del browser e scegli “Installa app” oppure “Aggiungi alla schermata Home”.');
    return;
  }
  installPrompt.prompt();
  const choice=await installPrompt.userChoice;
  installPrompt = null;
  if(choice.outcome==='accepted')installButton.hidden = true;
});
window.addEventListener('appinstalled', () => { if (installButton) installButton.hidden = true; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
boot();
