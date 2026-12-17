'use strict';
const H = require('./http'), U = require('./util');

async function attach(q, tenantId, services) {
  if (!services.length) return services;
  if (services.every(s => Array.isArray(s.operator_prices))) return services;
  const prices = await q.many('SELECT service_id,staff_id,price_cents FROM service_operator_prices WHERE tenant_id=$1 AND service_id=ANY($2::int[])', [tenantId, services.map(s => s.id)]);
  return services.map(s => ({ ...s, operator_prices: prices.filter(p => p.service_id === s.id).map(({ staff_id, price_cents }) => ({ staff_id, price_cents })) }));
}

function price(service, staffId) {
  const override = service.operator_prices?.find(p => +p.staff_id === +staffId);
  return override ? override.price_cents : service.operator_pricing_only ? null : service.price_cents;
}

function needsChoice(services) { return services.some(s => s.operator_pricing_only || s.operator_prices?.length); }

async function resolve(q, tenantId, services, staffId) {
  const rows = await attach(q, tenantId, services);
  return rows.map(s => {
    const amount = price(s, staffId);
    if (amount === null) throw H.bad(`Prezzo di ${s.name} da impostare per l’operatore selezionato`);
    return { ...s, price_cents: amount };
  });
}

function normalizeVariants(raw, enabled) {
  if (!enabled) return [];
  if (!Array.isArray(raw)) throw H.bad('Elenco varianti non valido');
  if (raw.length > 30) throw H.bad('Puoi inserire al massimo 30 varianti');
  return raw.map((v, idx) => {
    if (!v || typeof v !== 'object') throw H.bad(`Variante ${idx + 1} non valida`);
    const name = U.str(v.name, { required: true, max: 80, name: `Nome variante ${idx + 1}` });
    const price_cents = U.cents(v.price_cents ?? v.price_euros ?? 0, { min: 0, required: true, name: `Prezzo variante ${idx + 1}` });
    const duration_min = U.int(v.duration_min, { min: 5, max: 600, required: true, name: `Durata variante ${idx + 1}` });
    const processing_min = U.int(v.processing_min ?? 0, { min: 0, max: 600, name: `Posa variante ${idx + 1}` }) || 0;
    if (duration_min + processing_min > 600) throw H.bad(`Durata totale variante ${idx + 1} superiore a 600 minuti`);
    return { name, price_cents, duration_min, processing_min };
  });
}

function timing(input) {
  // Nuovo modello diretto: work_duration_min = lavoro operatore, processing_min = posa aggiuntiva
  if (input.work_duration_min !== undefined) {
    const data = { ...input };
    const work = U.int(input.work_duration_min, { min: 5, max: 600, required: true, name: 'Durata lavoro operatore' });
    const pause = U.int(input.processing_min ?? 0, { min: 0, max: 600, name: 'Tempo di posa' }) || 0;
    if (work % 5 || pause % 5) throw H.bad('Durata e tempo di posa devono essere multipli di cinque minuti');
    const total = work + pause;
    if (total > 600) throw H.bad('La somma di durata e posa non può superare 600 minuti');
    data.duration_min = total;
    data.processing_start_min = pause > 0 ? work : 0;
    data.processing_min = pause;
    if (input.has_buffer !== undefined) {
      data.buffer_min = U.bool(input.has_buffer) ? (U.int(input.buffer_min ?? 0, { min: 0, max: 180, name: 'Tempo di sanificazione' }) || 0) : 0;
    }
    return data;
  }
  // Retrocompatibilità modello a tre fasi (has_processing)
  if (input.has_processing === undefined) {
    if (input.has_buffer !== undefined) {
      return { ...input, buffer_min: U.bool(input.has_buffer) ? (U.int(input.buffer_min ?? 0, { min: 0, max: 180, name: 'Tempo di sanificazione' }) || 0) : 0 };
    }
    return input;
  }
  const active = U.bool(input.has_processing), data = { ...input };
  if (!active) return { ...data, processing_start_min: 0, processing_min: 0 };
  const before = U.int(input.processing_start_min, { min: 0, max: 600, required: true, name: 'Lavoro prima della posa' });
  const pause = U.int(input.processing_min, { min: 5, max: 600, required: true, name: 'Tempo di posa' });
  const after = U.int(input.processing_after_min, { min: 0, max: 600, required: true, name: 'Lavoro dopo la posa' });
  const total = before + pause + after;
  if (total > 600 || [before, pause, after].some(n => n % 5)) throw H.bad('I tempi devono essere multipli di cinque minuti e il totale non può superare 600 minuti');
  return { ...data, processing_start_min: before, processing_min: pause, duration_min: total };
}

module.exports = { attach, price, needsChoice, resolve, timing, normalizeVariants };
