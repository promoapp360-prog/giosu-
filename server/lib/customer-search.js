'use strict';

// Tutte le parole devono comparire, anche nell'ordine cognome/nome.
// I parametri restano separati dall'SQL e %, _ non diventano wildcard.
function customerSearch(value, params, {email=true}={}) {
  const tokens=String(value||'').trim().split(/\s+/).filter(Boolean).slice(0,12);
  return tokens.map(token=>{
    params.push(`%${token.replace(/[\\%_]/g,'\\$&')}%`);
    const key=`$${params.length}`;
    return `(c.first_name ILIKE ${key} OR c.last_name ILIKE ${key} OR c.phone ILIKE ${key}${email?` OR c.email ILIKE ${key}`:''})`;
  }).join(' AND ')||'TRUE';
}

module.exports={customerSearch};
