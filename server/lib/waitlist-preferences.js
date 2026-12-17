'use strict';
const U = require('./util');
const H = require('./http');

// Keep the chosen time in the existing notes field: this draft needs no
// schema changes and remains readable by the salon's current management UI.
function preferenceNotes(from, to, notes) {
  if (!from && !to) return U.str(notes, { max: 500 });
  if (!U.TIME_RE.test(from || '') || !U.TIME_RE.test(to || from || '')) throw H.bad('Orario richiesto non valido');
  to = to || from;
  if (to < from) throw H.bad('L’orario finale deve essere successivo o uguale a quello iniziale');
  const text = U.str(notes, { max: 400 });
  return `Orario richiesto: ${from} - ${to}${text ? '\n' + text : ''}`;
}

function preferredTimes(notes) {
  const match = /^Orario richiesto: (\d{2}:\d{2}) - (\d{2}:\d{2})(?:\n|$)/.exec(notes || '');
  return match ? { from: match[1], to: match[2] } : null;
}

module.exports = { preferenceNotes, preferredTimes };
