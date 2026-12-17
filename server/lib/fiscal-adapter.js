'use strict';
// Punto d'integrazione interno, NON un'emissione fiscale. Un futuro adattatore
// certificato richiederà configurazione e approvazione dedicate, outbox e idempotenza.
// Non chiamare provider esterni durante la transazione che chiude il conto.
function metadata(){return {status:'non_configurato',document_type:'non_fiscale',transmitted:false};}
module.exports={metadata};
