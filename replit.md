# Giò Parrucchieri · Sant'Agnello e Meta

Sito del salone, prenotazioni online e gestionale in italiano.

## Vincoli del progetto

- Conservare l'applicazione Node.js originale: non riscriverla, non convertirla in React e non ristrutturarla.
- Conservare Node.js 20, PostgreSQL 16 e la configurazione autoscale.
- Non aggiungere dati demo e non eseguire `npm run seed:demo` sul database del salone.
- Il tenant servito per impostazione predefinita è `gio-parrucchieri` (`DEFAULT_TENANT`).
- Usare solo contatti e informazioni pubblicamente verificati (sito gioparrucchieri.com, scheda Google) o confermati dal titolare.
- Colore del marchio e del pulsante **Prenota on line**: rosso `#FF0035` (variabile CSS `--gio-red`).

## Avvio

- `npm install`
- `npm start` esegue `node server/index.js`.
- Richiede `DATABASE_URL`, gestito da Replit (pannello Database → PostgreSQL).
- In sviluppo l'applicazione applica le proprie migrazioni (`server/migrations`) e carica i dati del salone (`server/seed.js`) al primo avvio. In pubblicazione (`REPLIT_DEPLOYMENT=1`) lo schema è gestito da Replit Publish.
- Niente artifact Replit (`artifacts/`) né template pnpm: la pubblicazione Autoscale usa solo la sezione `[deployment]` di `.replit` (`node server/index.js`, porta 3000 → 80). Non aggiungere artifact: una cartella `artifacts/` copiata da un'altra Repl non viene importata e il sito pubblicato risponde 404.
- Sito pubblico: `/`. Gestionale: `/admin`. Area clienti: `/area-clienti`. Stato: `/healthz`.

## Secrets

- `ADMIN_PASSWORD`: password iniziale dell'account `gio-admin`.
- `SESSION_SECRET`: stringa casuale lunga, obbligatoria per area clienti e prenotazione online.
- `PUBLIC_BASE_URL`: indirizzo https pubblico del sito.
- Email del salone (obbligatoria per la prenotazione online): `GMAIL_ENABLED=true`, `GMAIL_USER`, `GMAIL_APP_PASSWORD` (password per app di Google della casella del salone). Senza email attiva la prenotazione online risponde che il servizio non è ancora attivo.

## Due sedi

- Sedi: Sant'Agnello (principale, Corso Italia 72/74) e Meta (P.za Vittorio Veneto 12).
- Ogni sede ha il proprio listino: le categorie hanno il prefisso della sede (`Sant'Agnello · …`, `Meta · …`) e il sito pubblico raggruppa il listino per sede.
- I servizi sono `staff_restricted` e collegati in `staff_services` agli operatori della propria sede: la prenotazione online non mescola sedi e operatori.
- Nuovi operatori: abilitarli nel gestionale solo ai servizi della propria sede.

## Verifiche

- Test non distruttivi: `env -u TEST_DATABASE_URL RUN_WAITLIST_DB_TEST=1 npm test`.
- Non puntare `TEST_DATABASE_URL` al database normale o di produzione: la vecchia suite `test/e2e.test.js` elimina lo schema del database di test.
- Verifiche UI autenticate (Chromium, dati sintetici con ROLLBACK, schermate in `screenshots/`): `RUN_APPOINTMENT_UI_TEST=1 RUN_AGENDA_UI_TEST=1 RUN_CUSTOMER_UI_TEST=1 node --experimental-websocket scripts/check-appointment-ui.js`. Non usarlo in produzione.

## Regole del gestionale

- Ruoli: Base vede solo l'occupazione della propria agenda; Individuale i propri clienti e le note tecniche; Reception gestisce agende/clienti e cassa del giorno; admin e manager rappresentano il Proprietario.
- I rimborsi sono registrazioni gestionali: non muovono denaro. I movimenti di cassa sono append-only; le chiusure hanno audit.
- Ricevuta PDF non fiscale; `server/lib/fiscal-adapter.js` è solo un punto d'estensione inattivo.
- Agenda: forzatura solo fuori turno, mai sopra appuntamenti, blocchi, ferie o assenze. Rosso = origine online, blu = salone, verde = concluso/pagato.
- Tempi di posa: un servizio che inizia durante una posa deve terminare prima della ripresa del lavoro; il controllo vale per API online, amministrative e spostamenti.
- `services.online_bookable` è l'unico controllo per mostrare un servizio online. Extension, acconciatura sposa e trattamenti su consulenza non sono prenotabili online.
- Comunicazioni operative automatiche via Gmail (registrazione, recupero, conferme, modifiche, annullamenti, promemoria 24 h e 2 h). Il mittente mostra il nome del salone.
- Importazione clienti da CSV Treatwell: conserva ogni colonna originale, non unisce clienti e non crea appuntamenti o movimenti di cassa.
- Le versioni dei fogli di stile e della cache PWA (`public/sw.js`) si aggiornano insieme.

## Dati da confermare con il salone

- Durate dei servizi: stimate, il sito pubblica solo i prezzi.
- Orari della sede di Meta: impostati uguali a Sant'Agnello (mar–ven 09:00–19:30, sab 09:00–19:00).
- Telefono di Meta: il sito riporta sia 081 0571954 (contatti) sia 081 424 5290 (listino).
- Operatori: a Sant'Agnello c'è Giosuè; a Meta è presente il segnaposto "Operatore Meta" da rinominare.
