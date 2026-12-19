// Sito pubblico: menu mobile e immagini di riserva
(function () {
  var btn = document.querySelector('.menu-toggle');
  var nav = document.getElementById('main-nav');
  if (btn && nav) {
    btn.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    nav.addEventListener('click', function (e) { if (e.target.tagName === 'A') { nav.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); } });
  }

  // Prima e dopo da trascinare
  Array.prototype.forEach.call(document.querySelectorAll('.gc-compare'), function (fig) {
    var r = fig.querySelector('input');
    if (r) r.addEventListener('input', function () { fig.style.setProperty('--pos', r.value + '%'); });
  });
  // "Fatti richiamare": prepara il messaggio WhatsApp per il salone
  var form = document.querySelector('.gc-form');
  if (form) form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = form.elements, wa = form.getAttribute('data-wa');
    var d = f.data.value ? new Date(f.data.value + 'T12:00:00').toLocaleDateString('it-IT') : '';
    var text = 'Salve, sono ' + f.nome.value + '. Vorrei essere richiamata per un appuntamento a ' + f.sede.value + (d ? ' per il ' + d : '') + '. Numero: ' + f.numero.value + (f.email.value ? ' · Email: ' + f.email.value : '') + (f.messaggio.value ? '\n' + f.messaggio.value : '');
    if (wa) window.open(wa + (wa.indexOf('?') < 0 ? '?' : '&') + 'text=' + encodeURIComponent(text), '_blank', 'noopener');
  });
  // Se un'immagine non si carica mostra uno sfondo elegante al suo posto
  function fail(el) {
    if (el.classList.contains('img-fallback')) return;
    el.classList.add('img-fallback');
    if (el.parentElement) el.parentElement.classList.add('img-fallback-box');
  }
  document.addEventListener('error', function (e) { if (e.target && e.target.tagName === 'IMG') fail(e.target); }, true);
  // immagini già fallite prima del caricamento di questo script
  Array.prototype.forEach.call(document.images, function (img) { if (img.complete && !img.naturalWidth) fail(img); });

  var installButton = document.querySelector('[data-pwa-install]');
  var installPrompt = null;
  var isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  var ua=window.navigator.userAgent;
  var isIos = /iphone|ipad|ipod/i.test(ua)||(window.navigator.platform==='MacIntel'&&window.navigator.maxTouchPoints>1);
  var isAndroid=/android/i.test(ua);
  if (installButton && (isIos||isAndroid) && !isStandalone) installButton.hidden = false;
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    installPrompt = event;
    if (installButton && !isStandalone) installButton.hidden = false;
  });
  if (installButton) installButton.addEventListener('click', async function () {
    if (!installPrompt) {
      window.alert(isIos
        ? 'Su iPhone o iPad: apri il menu Condividi di Safari e scegli “Aggiungi alla schermata Home”.'
        : isAndroid
          ? 'Su Android: apri il menu ⋮ del browser e scegli “Installa app” oppure “Aggiungi a schermata Home”.'
          : 'Apri il menu del browser e scegli “Installa app” oppure “Aggiungi alla schermata Home”.');
      return;
    }
    installPrompt.prompt();
    var choice=await installPrompt.userChoice;
    installPrompt = null;
    if(choice.outcome==='accepted')installButton.hidden = true;
  });
  window.addEventListener('appinstalled', function () { if (installButton) installButton.hidden = true; });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
})();
