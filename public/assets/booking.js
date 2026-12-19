// Prenotazione online e gestione prenotazione (cliente)
(function () {
  'use strict';
  var AUD = { donna: 'Donna', uomo: 'Uomo', bambino: 'Bambino' };
  var WD = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
  var MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) el.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
      else el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }
  function euro(c) { return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format((c || 0) / 100); }
  function dur(m) { return m >= 60 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') : m + ' min'; }
  function addDays(d, n) { var p = d.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10); }
  function dObj(d) { var p = d.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
  function longDate(d) { return new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(dObj(d)); }
  function api(method, url, body) {
    return fetch(url, { method: method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'PromoApp' }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'Errore di rete'); e.status = r.status; throw e; } return d; }); });
  }

  // ------------------------------------------------------------------ prenotazione
  function BookingApp(root) {
    var S = { location: null, allStaff: [], step: 1, audience: null, services: [], openCategories: null, staff: null, staffExplicit: false, date: null, time: null, days: [], daysFrom: null, slots: null, cat: null, busy: false, error: null };
    var params = new URLSearchParams(location.search);
    function mount(el) {
      for (var i = 1; i < arguments.length; i++) {
        var n = arguments[i];
        if (n === null || n === undefined || n === false) continue;
        if (Array.isArray(n)) n.forEach(function (x) { if (x !== null && x !== undefined && x !== false) el.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
        else el.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
      }
    }
    function timeEnd(startTime, durMin) {
      var p = String(startTime || '00:00').split(':').map(Number);
      var tot = (p[0] || 0) * 60 + (p[1] || 0) + (durMin || 0);
      return String(Math.floor(tot / 60) % 24).padStart(2, '0') + ':' + String(tot % 60).padStart(2, '0');
    }

    function expandMandatory(ids) {
      var out = [], seen = {};
      function visit(id) {
        if (seen[id]) return;
        var s = S.cat.services.find(function (x) { return x.id === id; });
        if (!s) return;
        seen[id] = true;
        out.push(s);
        (s.mandatory_service_ids || []).forEach(visit);
      }
      ids.forEach(visit);
      return out;
    }
    function expandedServiceIds() { return expandMandatory(S.services).map(function (s) { return s.id; }); }
    function selected() { return expandMandatory(S.services); }
    function serviceAmount(s,id){var p=(s.operator_prices||[]).find(function(p){return p.staff_id===id;});return p?p.price_cents:s.operator_pricing_only?null:s.price_cents;}
    function staffCanDoOnline(m, s) {
      if (s.staff_restricted) return (m.online_service_ids || []).indexOf(s.id) >= 0;
      return !m.service_ids.length || (m.online_service_ids || m.service_ids).indexOf(s.id) >= 0;
    }
    function pricedChoice(){return selected().some(function(s){return s.operator_pricing_only||(s.operator_prices||[]).length;});}
    function totals() {
      var l=selected(),staff=S.staff?[S.staff]:eligibleStaff().map(function(m){return m.id;});
      var values=staff.map(function(id){return l.reduce(function(sum,s){return sum+serviceAmount(s,id);},0);});
      return {price:values.length?Math.min.apply(null,values):0,pending:!values.length,
        dur:l.reduce(function(a,s){return a+s.duration_min;},0),from:l.some(function(s){return s.price_from;})||pricedChoice()&&!S.staff};
    }
    function totalLabel(t){return t.pending?'Prezzo da impostare':(t.from?'da ':'')+euro(t.price);}
    function bundleFor(s){return expandMandatory([s.id]);}
    function serviceLabel(s){
      var bundle=bundleFor(s);
      if(S.staff){
        var exact=bundle.reduce(function(sum,item){var a=serviceAmount(item,S.staff);return sum===null||a===null?null:sum+a;},0);
        return exact===null?'Prezzo da impostare':(s.price_from?'da ':'')+euro(exact);
      }
      var values=S.cat.staff.filter(function(m){return bundle.every(function(item){return staffCanDoOnline(m,item)&&serviceAmount(item,m.id)!==null;});})
        .map(function(m){return bundle.reduce(function(sum,item){return sum+serviceAmount(item,m.id);},0);});
      if(!values.length){
        var fallback=bundle.reduce(function(sum,item){return sum+(item.price_cents||0);},0);
        return (s.price_from?'da ':'')+euro(fallback);
      }
      var hasVar=bundle.some(function(item){return item.price_from||item.operator_pricing_only||(item.operator_prices||[]).length;});
      return (hasVar?'da ':'')+euro(Math.min.apply(null,values));
    }
    function eligibleStaff() {
      var l = selected();
      return S.cat.staff.filter(function (m) {
        return l.every(function (s) { return staffCanDoOnline(m, s) && serviceAmount(s, m.id) !== null; });
      });
    }
    function matchesAudience(s, aud) {
      if (!s.online_bookable || s.package_only) return false;
      if (!S.cat.staff.some(function (m) { return staffCanDoOnline(m, s); })) return false;
      if (!serviceInSalon(s)) return false;
      if (aud === 'bambino') return s.audience === 'bambino';
      if (s.gender === 'unisex') return s.audience !== 'bambino';
      if (s.gender) return s.gender === aud && s.audience !== 'bambino';
      return s.audience === aud;
    }
    function salonList() { return (S.cat.locations || []).filter(function (l) { return S.allStaff.some(function (m) { return m.location_id === l.id; }); }); }
    function salonName(l) { return String(l && l.name || '').split(/\s+[–-]\s+/).pop(); }
    function multiSalon() { return salonList().length > 1; }
    function currentSalon() { return salonList().find(function (l) { return l.id === S.location; }) || null; }
    function chooseSalon(id) {
      S.location = id;
      S.cat.staff = S.allStaff.filter(function (m) { return m.location_id == null || m.location_id === id; });
      S.services = []; S.openCategories = null; S.staff = null; S.staffExplicit = false; S.audience = null;
      S.date = null; S.time = null; S.days = []; S.step = 1;
    }
    // Un operatore che lavora in tutte e due le sedi porta con sé i servizi di entrambe: si mostrano solo quelli della sede scelta.
    function serviceInSalon(s) {
      var l = currentSalon(); if (!l) return true;
      var cat = (S.cat.categories || []).find(function (c) { return c.id === s.category_id; }); if (!cat) return true;
      return !salonList().some(function (o) { return o.id !== l.id && String(cat.name).indexOf(salonName(o) + ' · ') === 0; });
    }
    function catLabel(name) {
      var l = currentSalon(), pre = l ? salonName(l) + ' · ' : '';
      return pre && name.indexOf(pre) === 0 ? name.slice(pre.length) : name;
    }
    function hasStaffStep() { return pricedChoice()||S.cat.booking.allow_staff_choice && eligibleStaff().length > 1; }

    function stepsBar(onSalon) { var extra = multiSalon() ? 1 : 0; var n = (hasStaffStep() ? 4 : 3) + extra; var cur = onSalon ? 1 : (S.step > 2 && !hasStaffStep() ? S.step - 1 : S.step) + extra; var bar = h('div', { class: 'steps', 'aria-hidden': 'true' }); for (var i = 1; i <= n; i++) bar.appendChild(h('span', { class: i <= cur ? 'on' : '' })); return bar; }
    function errBox() { return S.error ? h('div', { class: 'alert', role: 'alert', text: S.error }) : document.createTextNode(''); }

    function render() {
      root.innerHTML = '';
      if (!S.cat) { root.appendChild(h('div', { class: 'loading', text: 'Caricamento…' })); return; }
      if (!S.cat.booking.enabled) { root.appendChild(h('div', { class: 'alert info', text: 'Le prenotazioni online sono momentaneamente disattivate.' })); return; }
      if (multiSalon() && !S.location) return stepSalon();
      if (S.step === 1) return stepServices();
      if (S.step === 2) return stepStaff();
      if (S.step === 3) return stepWhen();
      if (S.step === 4) return stepDetails();
      if (S.step === 5) return stepDone();
    }

    function stepSalon() {
      var list = h('div', { class: 'booking-salons' }, salonList().map(function (l) {
        return h('button', { type: 'button', class: 'booking-salon', onclick: function () { chooseSalon(l.id); render(); } },
          h('strong', { text: salonName(l) }),
          l.address ? h('span', { class: 'meta', text: l.address }) : null,
          l.phone ? h('span', { class: 'meta', text: 'Tel. ' + l.phone }) : null);
      }));
      mount(root, stepsBar(true), h('div', { class: 'step-title', text: 'Scegli il salone' }), h('p', { class: 'muted', text: 'Seleziona la sede in cui vuoi prenotare: vedrai i servizi e gli orari di quel salone.' }), list);
    }

    function stepServices() {
      var auds = ['donna', 'uomo', 'bambino'].filter(function (a) { return S.cat.services.some(function (s) { return matchesAudience(s, a); }); });
      if (!S.audience || auds.indexOf(S.audience) < 0) S.audience = auds[0];
      var seg = auds.length < 2 ? null : h('div', { class: 'seg', role: 'group', 'aria-label': 'Per chi è il servizio' }, auds.map(function (a) {
        return h('button', { type: 'button', 'aria-pressed': String(S.audience === a), onclick: function () { S.audience = a; S.services = []; S.openCategories = null; render(); } }, AUD[a]);
      }));
      var list = h('div');
      var matching = S.cat.services.filter(function (s) { return matchesAudience(s, S.audience); });
      var catNames = [];
      var byCatName = {};
      matching.forEach(function (s) {
        var c = S.cat.categories.find(function (k) { return k.id === s.category_id; });
        var name = c ? catLabel(c.name) : 'Altri servizi';
        if (!byCatName[name]) { byCatName[name] = []; catNames.push(name); }
        byCatName[name].push(s);
      });
      if (!Array.isArray(S.openCategories)) {
        var selectedService = matching.find(function (s) { return S.services.indexOf(s.id) >= 0; });
        var selectedCategory = selectedService && S.cat.categories.find(function (c) { return c.id === selectedService.category_id; });
        S.openCategories = [selectedService ? (selectedCategory ? catLabel(selectedCategory.name) : 'Altri servizi') : catNames[0]].filter(Boolean);
      }
      catNames.forEach(function (cName) {
        var items = byCatName[cName];
        if (!items.length) return;
        var group = h('details', { class: 'booking-service-group' });
        group.open = S.openCategories.indexOf(cName) >= 0;
        group.appendChild(h('summary', { class: 'booking-service-summary' },
          h('span', { text: cName }),
          h('span', { class: 'small muted', text: items.length + (items.length === 1 ? ' servizio' : ' servizi') })));
        group.addEventListener('toggle', function () {
          var index = S.openCategories.indexOf(cName);
          if (group.open && index < 0) S.openCategories.push(cName);
          else if (!group.open && index >= 0) S.openCategories.splice(index, 1);
        });
        items.forEach(function (s) {
          var on = S.services.indexOf(s.id) >= 0;
          var bundle = bundleFor(s);
          var bundleDur = bundle.reduce(function (n, x) { return n + x.duration_min; }, 0);
          var included = bundle.slice(1).map(function (x) { return x.name; });
          var cb = h('input', { type: 'checkbox', checked: on, 'aria-label': s.name });
          var metaText = dur(bundleDur) + (included.length ? ' · Include: ' + included.join(', ') : '') + (s.description ? ' · ' + s.description : '');
          var row = h('label', { class: 'svc' + (on ? ' sel' : '') }, cb, h('div', { class: 'grow' }, h('div', null, h('strong', { text: s.name })), h('div', { class: 'meta', text: metaText })), h('strong', { text: serviceLabel(s) }));
          cb.addEventListener('change', function () { if (cb.checked) S.services.push(s.id); else S.services = S.services.filter(function (x) { return x !== s.id; }); render(); });
          group.appendChild(row);
        });
        list.appendChild(group);
      });
      var t = totals();
      var selectedIds=S.services.slice();
      var suggested=[];
      selected().forEach(function(service){
        (service.related_service_ids||[]).forEach(function(id){
          var candidate=S.cat.services.find(function(item){return item.id===Number(id);});
          if(candidate&&candidate.audience===S.audience&&candidate.online_bookable&&selectedIds.indexOf(candidate.id)<0&&!suggested.some(function(item){return item.id===candidate.id;}))suggested.push(candidate);
        });
      });
      var related=suggested.length?h('section',{class:'booking-related','aria-labelledby':'booking-related-title'},
        h('h3',{id:'booking-related-title',text:'Potrebbe interessarti'}),
        h('p',{class:'muted',text:'Aggiungi un servizio solo se vuoi includerlo nella prenotazione.'}),
        h('div',{class:'booking-related-list'},suggested.map(function(service){
          return h('div',{class:'booking-related-item'},
            h('div',{class:'grow'},h('strong',{text:service.name}),h('div',{class:'meta',text:dur(service.duration_min)+' · '+serviceLabel(service)})),
            h('button',{type:'button',class:'btn btn-sm btn-ghost','aria-label':'Aggiungi '+service.name,onclick:function(){S.services.push(service.id);render();}},'Aggiungi'));
        }))):null;
      var salonBar = multiSalon() && currentSalon() ? h('div', { class: 'booking-salon-current' }, h('span', null, 'Salone: ', h('strong', { text: salonName(currentSalon()) })),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: function () { S.location = null; S.cat.staff = S.allStaff; render(); } }, 'Cambia salone')) : null;
      mount(root, stepsBar(), h('div', { class: 'step-title', text: 'Scegli i servizi' }), salonBar, h('p', { class: 'muted', text: 'Puoi selezionarne più di uno: verranno eseguiti uno dopo l’altro.' }), seg, list, related,
        h('div', { class: 'summary-bar' }, h('div', null, S.services.length ? [h('strong', { text: totalLabel(t) }), h('div', { class: 'small muted', text: 'Durata ' + dur(t.dur) })] : h('span', { class: 'muted', text: 'Nessun servizio selezionato' })),
          h('button', { class: 'btn btn-primary', disabled: !S.services.length||!eligibleStaff().length, onclick: function () {
            var elig = eligibleStaff();
            if (hasStaffStep()) { S.step = 2; }
            else { S.step = 3; S.staff = elig.length === 1 ? elig[0].id : null; S.staffExplicit = false; }
            S.date = null; S.time = null; S.waitDone = null; S.waitOpen = false; S.days = []; render();
            if (S.step === 3) loadDays();
          } }, 'Continua')));
    }

    function stepStaff() {
      var list = eligibleStaff();
      if(pricedChoice()&&!list.some(function(m){return m.id===S.staff;})){S.staff=list.length===1?list[0].id:null;S.staffExplicit=false;}
      var box = h('div', { class: 'staff-list' }, h('button', { type: 'button', class: 'staff-opt', 'aria-pressed': String(!S.staff), onclick: function () { S.staff = null; S.staffExplicit = false; render(); } }, h('div', { class: 'av', text: '★' }), h('strong', { text: 'Nessuna preferenza' }), h('div', { class: 'small muted', text: 'Primo disponibile' })));
      if(pricedChoice())box.replaceChildren(h('p',{class:'small muted',text:'Scegli l’operatore: il prezzo dipende dalla persona selezionata.'}));
      list.forEach(function (m) {
        var role = m.role_title && m.role_title.trim().toLowerCase() !== 'phonista' ? m.role_title.trim() : '';
        box.appendChild(h('button', { type: 'button', class: 'staff-opt', 'aria-pressed': String(S.staff === m.id), onclick: function () { S.staff = m.id; S.staffExplicit = true; render(); } },
          h('div', { class: 'av' }, m.photo_url ? h('img', { src: m.photo_url, alt: '' }) : m.name.slice(0, 1)), h('strong', { text: m.name }), role ? h('div', { class: 'small muted', text: role }) : null,
          pricedChoice()?h('div',{class:'small',text:euro(selected().reduce(function(n,s){return n+serviceAmount(s,m.id);},0))}):null));
      });
      mount(root, stepsBar(), h('div', { class: 'step-title', text: 'Con chi?' }), box,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: function () { S.step = 1; render(); } }, '← Indietro'), h('button', { class: 'btn btn-primary',disabled:pricedChoice()&&!S.staff, onclick: function () { S.step = 3; S.date = null; S.time = null; S.waitDone = null; S.waitOpen = false; S.days = []; render(); loadDays(); } }, 'Continua')));
    }

    function loadDays(more) {
      if (more && S.loadingDays) return;
      var ids = expandedServiceIds();
      var search = ids.join(',') + '|' + S.staff;
      var from = more ? addDays(S.days[S.days.length - 1].date, 1) : S.cat.today;
      var q = '/api/public/days?from=' + from + '&days=14&services=' + ids.join(',') + (S.staff ? '&staff=' + S.staff : '');
      S.loadingDays = true;
      api('GET', q).then(function (r) {
        if (S.step !== 3 || search !== expandedServiceIds().join(',') + '|' + S.staff) return;
        S.days = more ? S.days.concat(r.days) : r.days; S.loadingDays = false;
        S.days = S.days.filter(function (d) { return d.date <= addDays(S.cat.today, S.cat.booking.max_advance_days); });
        if (!S.date) {
          var first = S.days.find(function (d) { return d.date === params.get('giorno') && !d.closed; }) ||
            S.days.find(function (d) { return d.available; }) || S.days.find(function (d) { return !d.closed; });
          if (first) { S.date = first.date; loadSlots(); }
        }
        render();
      }).catch(function (e) { S.loadingDays = false; S.error = e.message; render(); });
    }
    function loadSlots() {
      var date = S.date;
      var ids = expandedServiceIds();
      var request = S.slotRequest = (S.slotRequest || 0) + 1;
      S.slots = null; S.time = null; S.slotError = false;
      api('GET', '/api/public/availability?date=' + S.date + '&services=' + ids.join(',') + (S.staff ? '&staff=' + S.staff : ''))
        .then(function (r) {
          if (S.date !== date || S.slotRequest !== request) return; S.slots = r.slots; render();
          if (params.get('attesa') === '1' && !S.waitFocused) {
            S.waitFocused = true;
            requestAnimationFrame(function () { var card = document.getElementById('lista-attesa'); if (card) card.scrollIntoView({ block: 'start' }); });
          }
        }).catch(function (e) { if (S.date !== date || S.slotRequest !== request) return; S.slotError = true; S.error = e.message; render(); });
    }

    function stepWhen() {
      var strip = h('div', { class: 'days', role: 'group', 'aria-label': 'Giorni' });
      S.days.forEach(function (d) {
        var o = dObj(d.date);
        var canWait = S.cat.booking.waitlist_enabled && !d.closed;
        strip.appendChild(h('button', { type: 'button', class: 'day' + (!d.available && canWait ? ' day-waitlist' : ''), disabled: !d.available && !canWait, 'aria-pressed': String(S.date === d.date), 'aria-label': longDate(d.date) + (d.available ? '' : d.closed ? ' – chiuso' : ' – lista d’attesa'),
          onclick: function () { if (S.date !== d.date) { S.waitOpen = false; S.waitDone = null; } S.date = d.date; S.error = null; loadSlots(); render(); } }, h('small', { text: WD[o.getUTCDay()] }), h('b', { text: String(o.getUTCDate()) }), h('small', { text: !d.available ? (d.closed ? 'Chiuso' : 'Attesa') : MONTHS[o.getUTCMonth()] })));
      });
      var maxDate = addDays(S.cat.today, S.cat.booking.max_advance_days);
      if (S.days.length && S.days[S.days.length - 1].date < maxDate) strip.appendChild(h('button', { type: 'button', class: 'day', onclick: function () { loadDays(true); } }, h('small', { text: 'altri' }), h('b', { text: '→' }), h('small', { text: 'giorni' })));
      var times = h('div');
      if (S.loadingDays && !S.days.length) times.appendChild(h('div', { class: 'loading', text: 'Cerco le disponibilità…' }));
      else if (S.date) {
        times.appendChild(h('h3', { text: longDate(S.date) }));
        if (S.slotError) times.appendChild(h('button', { class: 'btn btn-ghost', onclick: function () { S.error = null; loadSlots(); render(); } }, 'Riprova a caricare gli orari'));
        else if (S.slots === null) times.appendChild(h('div', { class: 'loading', text: 'Carico gli orari…' }));
        else if (!S.slots.length) times.appendChild(h('p', { class: 'muted', text: 'Nessun orario libero in questo giorno.' }));
        else {
          var parts = [['Mattina', function (t) { return t < '13:00'; }], ['Pomeriggio', function (t) { return t >= '13:00'; }]];
          parts.forEach(function (p) {
            var l = S.slots.filter(function (s) { return p[1](s.time); });
            if (!l.length) return;
            times.appendChild(h('div', { class: 'svc-cat', text: p[0] }));
            times.appendChild(h('div', { class: 'times' }, l.map(function (s) { return h('button', { type: 'button', class: 'time', 'aria-pressed': String(S.time === s.time), onclick: function () { S.time = s.time; render(); } }, s.time); })));
          });
        }
        if (S.cat.booking.waitlist_enabled && S.slots !== null && !S.slotError) times.appendChild(waitlistBox());
      }
      else if (!S.loadingDays) times.appendChild(h('p', { class: 'muted', text: 'Non ci sono giorni prenotabili in questo periodo. Puoi cercare nei giorni successivi.' }));
      mount(root, stepsBar(), h('div', { class: 'step-title', text: 'Quando?' }), h('p', { class: 'muted', text: 'Scegli un orario libero oppure richiedi la lista d’attesa per il giorno che preferisci.' }), errBox(), strip, times,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: function () { S.step = hasStaffStep() ? 2 : 1; render(); } }, '← Indietro'),
          h('button', { class: 'btn btn-primary', disabled: !S.time, onclick: function () { S.step = 4; S.error = null; render(); } }, 'Continua')));
    }

    function waitlistBox() {
      if (S.waitDone && S.waitDone.date === S.date) return h('div', { class: 'waitlist-card', id: 'lista-attesa', role: 'status' },
        h('h3', { text: 'Richiesta registrata in lista d’attesa' }),
        h('p', { text: longDate(S.date) + ' · ' + S.waitDone.from + (S.waitDone.to !== S.waitDone.from ? ' – ' + S.waitDone.to : '') }),
        h('p', { class: 'small muted', text: 'Non è ancora una prenotazione. Il salone può vedere la tua richiesta. L’invio automatico dell’email di conferma è in preparazione.' }));
      var box = h('div', { class: 'waitlist-card', id: 'lista-attesa' }, h('p', { class: 'eyebrow', text: 'Lista d’attesa' }),
        h('h3', { text: S.slots.length ? 'Non trovi l’orario che cerchi?' : 'Il giorno è pieno? Resta in lista.' }),
        h('p', { class: 'muted', text: 'Indica l’orario che preferisci per ' + longDate(S.date) + '. Se si libera un posto compatibile, potrai confermare prima di prenotare.' }));
      if (!S.waitOpen) {
        box.appendChild(h('button', { class: 'btn btn-primary', type: 'button', onclick: function () { S.waitOpen = true; S.time = null; render(); } }, 'Mettimi in lista d’attesa'));
        return box;
      }
      var form = detailsForm(function (data) {
        var date = S.date;
        return api('POST', '/api/public/waitlist', Object.assign(data, { services: expandedServiceIds(), staff_id: S.staff, date_from: date, date_to: date }))
          .then(function () { S.waitDone = { date: date, from: data.time_from, to: data.time_to || data.time_from }; render(); });
      }, 'Invia richiesta di lista d’attesa', true);
      box.append(h('p', { class: 'small muted', text: 'Per un orario preciso, indica la stessa ora nei due campi. La richiesta non prenota automaticamente un posto.' }), form,
        h('p', { class: 'small waitlist-draft-note', text: 'Email automatica in preparazione: in questa bozza la richiesta viene registrata, ma non viene inviata alcuna email.' }),
        h('details', { class: 'waitlist-email-preview' }, h('summary', { text: 'Anteprima dell’email di conferma' }),
          h('p', null, h('strong', { text: 'Oggetto: Si è liberato un posto da Giò Parrucchieri' })),
          h('p', { text: 'Ciao [nome], si è liberato un posto per [servizio] il ' + longDate(S.date) + ' alle [ora], compatibile con la tua richiesta.' }),
          h('p', { text: 'Conferma se desideri accettare l’appuntamento. L’apertura dell’email non costituisce una prenotazione.' }),
          h('span', { class: 'waitlist-email-cta', text: 'Conferma appuntamento · anteprima non attiva' })));
      return box;
    }

    function detailsForm(onSubmit, label, compact) {
      var f = h('form', { novalidate: true });
      function field(name, lab, type, req, auto) { return h('div', { class: 'field' }, h('label', { for: 'f_' + name, text: lab + (req ? ' *' : '') }), h('input', { id: 'f_' + name, name: name, type: type || 'text', required: req, autocomplete: auto || 'off' })); }
      if (compact) f.appendChild(h('div', { class: 'grid2' }, field('time_from', 'Orario desiderato dalle', 'time', true), field('time_to', 'Alle', 'time', false)));
      f.append(h('div', { class: 'grid2' }, field('first_name', 'Nome', 'text', true, 'given-name'), field('last_name', 'Cognome', 'text', !compact, 'family-name')),
        h('div', { class: 'grid2' }, field('phone', 'Telefono', 'tel', true, 'tel'), field('email', 'Email', 'email', true, 'email')),
        compact ? document.createTextNode('') : h('div', { class: 'field' }, h('label', { for: 'f_notes', text: 'Note per il salone' }), h('textarea', { id: 'f_notes', name: 'notes', rows: '2', maxlength: '500' })),
        h('input', { class: 'hp', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'consent_privacy', required: true }), h('span', null, 'Ho letto l’', h('a', { href: '/privacy', target: '_blank', text: 'informativa privacy' }), ' e acconsento al trattamento dei dati per gestire la prenotazione. *')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'consent_marketing' }), h('span', { text: 'Desidero ricevere offerte e auguri (facoltativo).' })),
        h('button', { class: 'btn btn-primary btn-lg', type: 'submit', disabled: S.busy || (!compact && !S.cat.booking.customer_email_ready), style: 'width:100%;margin-top:8px' }, S.busy ? 'Invio in corso…' : label));
      if (!compact && S.customer && S.customer.authenticated && S.customer.mode === 'account') {
        ['first_name','last_name','phone','email'].forEach(function(k){f.elements.namedItem(k).value=S.customer.profile[k]||'';});
        f.elements.namedItem('email').readOnly=true;
      }
      f.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (!f.reportValidity()) return;
        var fd = new FormData(f); var data = {};
        fd.forEach(function (v, k) { data[k] = v; });
        data.consent_privacy = !!f.elements.namedItem('consent_privacy').checked; data.consent_marketing = !!f.elements.namedItem('consent_marketing').checked;
        if (!data.first_name || !data.phone || (!compact && !data.last_name)) { S.error = 'Compila i campi obbligatori'; render(); return; }
        if (!data.consent_privacy) { S.error = 'Per prenotare è necessario accettare l’informativa privacy'; render(); return; }
        if (compact) {
          var oldError = f.querySelector('[role="alert"]'); if (oldError) oldError.remove();
          if (data.time_to && data.time_to < data.time_from) { f.appendChild(h('p', { class: 'alert', role: 'alert', text: 'L’orario finale deve essere successivo o uguale a quello iniziale.' })); return; }
          var submit = f.querySelector('[type="submit"]');
          if (submit.disabled) return;
          submit.disabled = true; submit.textContent = 'Invio in corso…';
          Promise.resolve().then(function () { return onSubmit(data); }).catch(function (e) {
            f.appendChild(h('p', { class: 'alert', role: 'alert', text: e.message }));
          }).finally(function () { submit.disabled = false; submit.textContent = label; });
        } else onSubmit(data);
      });
      return f;
    }

    function stepDetails() {
      var t = totals();
      var st = S.staff ? S.cat.staff.find(function (m) { return m.id === S.staff; }) : null;
      var svcList = h('ul', { class: 'recap-services' }, selected().map(function (s) {
        var amt = S.staff ? serviceAmount(s, S.staff) : s.price_cents;
        return h('li', null, h('span', { text: s.name }), h('span', { class: 'small muted', text: dur(s.duration_min) + ' · ' + euro(amt !== null ? amt : s.price_cents) }));
      }));
      var endTime = timeEnd(S.time, t.dur);
      var recap = h('div', { class: 'recap' }, h('dl', null, currentSalon() ? [h('dt', { text: 'Salone' }), h('dd', { text: salonName(currentSalon()) + (currentSalon().address ? ' · ' + currentSalon().address : '') })] : null, h('dt', { text: 'Servizi' }), h('dd', null, svcList),
        h('dt', { text: 'Quando' }), h('dd', { text: longDate(S.date) + ' · ' + S.time + ' – ' + endTime }), h('dt', { text: 'Con' }), h('dd', { text: st ? st.name : 'Primo disponibile' }),
        h('dt', { text: 'Totale' }), h('dd', { text: totalLabel(t) + ' · ' + dur(t.dur) })));
      var form = detailsForm(function (data) {
        var ids = expandedServiceIds();
        var payloadKey=JSON.stringify([data,S.date,S.time,ids,S.staff,S.staffExplicit]);
        if(S.requestPayload!==payloadKey){S.requestPayload=payloadKey;S.requestKey=crypto.randomUUID();}
        data.request_key=S.requestKey;
        S.busy = true; S.error = null; render();
        api('POST', '/api/public/book', Object.assign(data, { date: S.date, time: S.time, services: ids, staff_id: S.staff, requested_staff: !!(S.staff && S.staffExplicit), audience: S.audience }))
          .then(function (r) { S.busy = false; S.result = r; S.step = 5; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); })
          .catch(function (e) {
            S.busy = false; S.error = e.message;
            if (e.status === 409) { S.step = 3; S.time = null; loadSlots(); }
            render();
          });
      }, 'Conferma prenotazione');
      mount(root, stepsBar(), h('div', { class: 'step-title', text: 'I tuoi dati' }), recap, errBox(),
        !S.cat.booking.customer_email_ready ? h('p', { class: 'alert', role: 'status', text: 'Il servizio email del salone è in configurazione. Le nuove prenotazioni online saranno disponibili dopo l’attivazione. Contatta direttamente il salone.' }) : null,
        h('p', { class: 'muted', text: 'Puoi prenotare senza registrarti. L’email è obbligatoria: riceverai un codice riservato per gestire questo appuntamento.' }),
        h('p', null, h('a', { href: '/area-clienti', text: 'Hai un account? Accedi all’area clienti' })), form,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: function () { S.step = 3; render(); } }, '← Cambia orario')),
        S.cat.booking.terms ? h('p', { class: 'small muted', text: S.cat.booking.terms }) : null);
    }

    function stepDone() {
      var r = S.result; var b = r.booking;
      var hash = new URLSearchParams({reference:r.reference||''});
      if(r.challenge_id)hash.set('verify',r.challenge_id);
      var link = '/area-clienti#'+hash.toString();
      root.append(h('div', { class: 'center' }, h('div', { class: 'success-ic', text: '✓' }), h('div', { class: 'step-title', text: b.status === 'in_attesa' ? 'Richiesta inviata!' : 'Prenotazione confermata!' }),
        h('p', { class: 'muted', text: b.status === 'in_attesa' ? 'Il salone confermerà a breve il tuo appuntamento.' : 'Ti aspettiamo!' })),
        h('div', { class: 'recap' }, h('dl', null, h('dt', { text: 'Quando' }), h('dd', { text: longDate(b.date) + ' alle ' + b.time }), h('dt', { text: 'Servizi' }), h('dd', { text: b.services.map(function (s) { return s.name; }).join(', ') }),
          h('dt', { text: 'Con' }), h('dd', { text: b.staff || '' }), h('dt', { text: 'Totale' }), h('dd', { text: euro(b.total_cents) }))),
        h('p',null,h('strong',{text:'Riferimento prenotazione: '+r.reference})),
        h('p', {class:r.delivery==='errore'?'alert':'muted',text:r.delivery_message||(r.delivery==='account'?'Trovi l’appuntamento nella tua area clienti.':r.delivery==='inviato'?'Il codice riservato è stato affidato a Gmail per l’invio. Controlla anche la cartella spam.':'La prenotazione era già stata registrata. Dall’area clienti puoi richiedere un nuovo codice senza riprenotare.')}),
        h('p',{text:r.delivery==='account'?'Puoi consultare, spostare o annullare questo appuntamento accedendo all’area clienti con email e password.':'Per consultare, spostare o annullare questo appuntamento apri l’area clienti e inserisci il codice ricevuto via email.'}),
        h('div', { class: 'actions' }, h('a', { class: 'btn btn-ghost', href: '/' }, 'Torna al sito'), h('a', { class: 'btn btn-primary', href: link }, 'Gestisci prenotazione')));
    }

    Promise.all([api('GET', '/api/public/catalog'),api('GET','/api/customer/me')]).then(function (data) {
      var cat=data[0];S.customer=data[1];
      S.cat = cat;
      S.allStaff = cat.staff.slice();
      var pre = parseInt(params.get('servizio'), 10);
      var preSvc = cat.services.find(function (s) { return s.id === pre; });
      var sedeParam = String(params.get('sede') || '').toLowerCase();
      var slug = function (v) { return String(v || '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''); };
      var bySlug = sedeParam && salonList().find(function (l) { return String(l.id) === sedeParam || slug(salonName(l)) === slug(sedeParam); });
      var preSalon = bySlug ? bySlug.id : null;
      if (!preSalon && preSvc) {
        var doer = S.allStaff.find(function (m) { return staffCanDoOnline(m, preSvc); });
        if (doer && preSvc.staff_restricted) preSalon = doer.location_id;
      }
      if (multiSalon() && salonList().some(function (l) { return l.id === preSalon; })) chooseSalon(preSalon);
      var svc = cat.services.find(function (s) { return s.id === pre && s.online_bookable; });
      if (svc) { S.audience = svc.audience; S.services = [svc.id]; }
      if (svc && params.get('attesa') === '1' && cat.booking.waitlist_enabled) {
        S.step = 3; S.waitOpen = true; loadDays();
      }
      render();
    }).catch(function (e) { root.innerHTML = ''; root.appendChild(h('div', { class: 'alert', text: e.message })); });
    render();
  }

  // ------------------------------------------------------------------ gestione prenotazione
  function ManageApp(root) {
    var token = location.pathname.split('/').pop();
    var S = { b: null, mode: 'view', error: null, ok: null, date: null, slots: null, time: null };
    function load() { api('GET', '/api/public/booking/' + token).then(function (b) { S.b = b; render(); }).catch(function (e) { S.error = e.message; render(); }); }
    var STATUS = { in_attesa: 'In attesa di conferma', confermato: 'Confermata', arrivato: 'In salone', in_lavorazione: 'In corso', completato: 'Completata', cancellato: 'Annullata', assente: 'Non presentato' };
    function render() {
      root.innerHTML = '';
      if (!S.b) { root.appendChild(S.error ? h('div', { class: 'alert', text: S.error }) : h('div', { class: 'loading', text: 'Caricamento…' })); return; }
      var b = S.b;
      root.append(h('div', { class: 'step-title', text: 'Ciao ' + (b.customer_first_name || '') + '!' }), S.ok ? h('div', { class: 'alert ok', text: S.ok }) : document.createTextNode(''), S.error ? h('div', { class: 'alert', text: S.error }) : document.createTextNode(''),
        h('div', { class: 'recap' }, h('dl', null, h('dt', { text: 'Stato' }), h('dd', { text: STATUS[b.status] || b.status }), h('dt', { text: 'Quando' }), h('dd', { text: longDate(b.date) + ' alle ' + b.time }),
          h('dt', { text: 'Servizi' }), h('dd', { text: b.services.map(function (s) { return s.name; }).join(', ') }), h('dt', { text: 'Con' }), h('dd', { text: b.staff || '' }), h('dt', { text: 'Totale' }), h('dd', { text: euro(b.total_cents) }))));
      if (!b.editable) {
        if (['in_attesa', 'confermato'].indexOf(b.status) >= 0) root.appendChild(h('div', { class: 'alert info', text: 'Non è più possibile modificare online questa prenotazione. Per qualsiasi necessità contatta il salone.' }));
        root.appendChild(h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: '/prenota' }, 'Nuova prenotazione'), h('a', { class: 'btn btn-ghost', href: '/' }, 'Torna al sito')));
        return;
      }
      if (S.mode === 'view') {
        root.appendChild(h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: function () { if (confirmBox()) cancel(); } }, 'Annulla prenotazione'),
          h('button', { class: 'btn btn-primary', onclick: function () { S.mode = 'move'; S.date = b.date; S.ok = null; loadSlots(); render(); } }, 'Sposta appuntamento')));
        return;
      }
      var today = new Date().toISOString().slice(0, 10);
      var strip = h('div', { class: 'days' });
      for (var i = 0; i < 21; i++) { (function (d) { var o = dObj(d); strip.appendChild(h('button', { type: 'button', class: 'day', 'aria-pressed': String(S.date === d), onclick: function () { S.date = d; loadSlots(); render(); } }, h('small', { text: WD[o.getUTCDay()] }), h('b', { text: String(o.getUTCDate()) }), h('small', { text: MONTHS[o.getUTCMonth()] }))); })(addDays(today, i)); }
      var t = h('div');
      if (S.slots === null) t.appendChild(h('div', { class: 'loading', text: 'Carico gli orari…' }));
      else if (!S.slots.length) t.appendChild(h('p', { class: 'muted', text: 'Nessun orario disponibile in questo giorno.' }));
      else t.appendChild(h('div', { class: 'times' }, S.slots.map(function (s) { return h('button', { type: 'button', class: 'time', 'aria-pressed': String(S.time === s.time), onclick: function () { S.time = s.time; render(); } }, s.time); })));
      root.append(h('h3', { text: 'Scegli il nuovo orario' }), strip, t, h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: function () { S.mode = 'view'; render(); } }, 'Indietro'),
        h('button', { class: 'btn btn-primary', disabled: !S.time, onclick: move }, 'Conferma nuovo orario')));
    }
    function confirmBox() { return window.confirm('Vuoi davvero annullare la prenotazione?'); }
    function loadSlots() { S.slots = null; S.time = null; api('GET', '/api/public/booking/' + token + '/availability?date=' + S.date).then(function (r) { S.slots = r.slots; render(); }).catch(function (e) { S.error = e.message; render(); }); }
    function cancel() { api('POST', '/api/public/booking/' + token + '/cancel').then(function (b) { S.b = b; S.ok = 'Prenotazione annullata. Speriamo di vederti presto!'; S.error = null; render(); }).catch(function (e) { S.error = e.message; render(); }); }
    function move() { api('POST', '/api/public/booking/' + token + '/reschedule', { date: S.date, time: S.time }).then(function (b) { S.b = b; S.mode = 'view'; S.ok = 'Appuntamento spostato!'; S.error = null; render(); }).catch(function (e) { S.error = e.message; if (e.status === 409) loadSlots(); render(); }); }
    load(); render();
  }

  // The invitation link is read-only. Booking happens only after the visitor
  // presses the explicit confirmation button and the server rechecks the slot.
  function WaitlistInviteApp(root) {
    var token = location.pathname.split('/').pop();
    var S = { invite: null, error: null, busy: false, appointmentToken: null };
    function render() {
      root.innerHTML = '';
      if (!S.invite) {
        root.appendChild(S.error ? h('div', { class: 'alert', role: 'alert', text: S.error }) : h('div', { class: 'loading', text: 'Caricamento…' }));
        return;
      }
      var i = S.invite;
      if (S.error) root.appendChild(h('div', { class: 'alert', role: 'alert', text: S.error }));
      var status = {
        pending: 'Questo posto è disponibile per te.',
        expired: 'Questo invito è scaduto.',
        accepted: 'Appuntamento confermato.',
        unavailable: 'Il posto non è più disponibile.',
        failed: 'Questo invito non è attivo.',
      }[i.status] || 'Invito non disponibile.';
      root.append(h('div', { class: 'step-title', text: i.first_name ? 'Ciao ' + i.first_name + '!' : 'Invito lista d’attesa' }),
        h('div', { class: 'alert ' + (i.status === 'accepted' ? 'ok' : 'info'), role: 'status', text: status }));
      if (i.date && i.time) {
        var expiry = new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(i.expires_at));
        root.appendChild(h('div', { class: 'recap' }, h('dl', null,
          h('dt', { text: 'Giorno e ora' }), h('dd', { text: longDate(i.date) + ' alle ' + i.time }),
          h('dt', { text: 'Servizi' }), h('dd', { text: i.services.join(', ') }),
          h('dt', { text: 'Operatore' }), h('dd', { text: i.staff || '' }),
          i.status === 'pending' ? [h('dt', { text: 'Scadenza' }), h('dd', { text: expiry })] : null)));
      }
      if (i.status === 'pending') {
        root.appendChild(h('p', { class: 'muted', text: 'L’apertura di questa pagina non conferma l’appuntamento. Per accettare, premi il pulsante qui sotto.' }));
        root.appendChild(h('button', { class: 'btn btn-primary', disabled: S.busy, onclick: accept }, S.busy ? 'Conferma in corso…' : 'Conferma appuntamento'));
      }
      if (i.status === 'accepted' && (S.appointmentToken || i.appointment_token)) {
        root.appendChild(h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: '/prenotazione/' + (S.appointmentToken || i.appointment_token) }, 'Gestisci appuntamento')));
      }
      root.appendChild(h('div', { class: 'actions' }, h('a', { class: 'btn btn-ghost', href: '/' }, 'Torna al sito')));
    }
    function load() {
      api('GET', '/api/public/waitlist-invite/' + encodeURIComponent(token))
        .then(function (invite) { S.invite = invite; render(); })
        .catch(function (e) { S.error = e.message; render(); });
    }
    function accept() {
      S.busy = true; S.error = null; render();
      api('POST', '/api/public/waitlist-invite/' + encodeURIComponent(token) + '/accept', { confirm: true })
        .then(function (result) {
          S.busy = false; S.appointmentToken = result.token;
          S.invite = Object.assign({}, S.invite, result, { status: 'accepted' });
          render();
        })
        .catch(function (e) { S.busy = false; S.error = e.message; load(); });
    }
    render(); load();
  }

  var b = document.getElementById('booking-app'); if (b) BookingApp(b);
  var m = document.getElementById('manage-app'); if (m) ManageApp(m);
  var w = document.getElementById('waitlist-invite-app'); if (w) WaitlistInviteApp(w);
})();
