'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseBvanityCsv } = require('../server/lib/bvanity-import');

const HEAD = '"Anagrafica","Città","Provincia","Pren.attive","Primo ingresso","Ultimo ingresso","Prossimo appuntamento","Ingressi","Frequenza passaggi in salone","Assenze/mancato","Tot produttività","Totale spesa","Valore fiches"';
const row = (a, ingressi = '0', primo = '-', ultimo = '-', spesa = '0,00€') => `"${a}","","","0","${primo}","${ultimo}","-","${ingressi}","-","0","0,00€","${spesa}","0,00€"`;

test('legge l’anagrafica B-Vanity: nome, email, telefono, nascita, ingressi', () => {
  const csv = [HEAD,
    row('Prova Uno - prova@example.com - +393330000001 - 05/03/1990', '4', '11/05/2025', '18/12/2025', '1.234,50€'),
    row('Prova Due - \u202a+39 333 000 0002\u202c'),
    row('Solo Nome')].join('\n');
  const p = parseBvanityCsv(Buffer.from(csv));
  assert.equal(p.records.length, 3);
  const [a, b, c] = p.records;
  assert.equal(a.first_name, 'Prova Uno');
  assert.equal(a.email, 'prova@example.com');
  assert.equal(a.phone_norm, '+393330000001');
  assert.equal(a.birth_date, '1990-03-05');
  assert.equal(a.visits, 4);
  assert.equal(a.last_visit, '2025-12-18');
  assert.equal(a.spent_cents, 123450);
  assert.equal(b.phone_norm, '+393330000002');
  assert.equal(c.phone, null);
  assert.equal(p.stats.with_visits, 1);
});

test('rifiuta un CSV che non è l’export clienti B-Vanity', () => {
  assert.throws(() => parseBvanityCsv(Buffer.from('"Nome","Telefono"\n"a","b"')), /B-Vanity/);
});

test('export appuntamenti B-Vanity: accetta il formato giusto e rifiuta il resto', () => {
  const { parse } = require('../server/lib/bvanity-appointments');
  const ok = { format: 'bvanity-appointments', customers: [], appointments: [{ shop: 'sa', group: 'g1', start: '2027-01-05T09:00:00Z', end: '2027-01-05T09:30:00Z', service: 'Taglio', operator: 'Giosuè', customer: 'c1' }] };
  assert.equal(parse(Buffer.from(JSON.stringify(ok))).data.appointments.length, 1);
  assert.throws(() => parse(Buffer.from('{"a":1}')), /B-Vanity/);
  assert.throws(() => parse(Buffer.from(JSON.stringify({ ...ok, appointments: [{ ...ok.appointments[0], end: '2027-01-05T08:00:00Z' }] }))), /non validi/);
});

test('export magazzino/uscite/card B-Vanity: formato riconosciuto', () => {
  const { parse } = require('../server/lib/bvanity-extra');
  assert.equal(parse(Buffer.from(JSON.stringify({ format: 'bvanity-extra', products: [], expenses: [], cards: [] }))).data.products.length, 0);
  assert.throws(() => parse(Buffer.from('{"format":"altro"}')), /B-Vanity/);
});
