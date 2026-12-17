-- @optional
-- Solo sviluppo: rimette il vincolo tolto dalla 018, così lo schema di sviluppo torna uguale a quello pubblicato
-- e Replit Publish non deve più generare modifiche su busy_blocks (il suo "DROP INDEX" falliva in produzione).
-- I doppioni dal gestionale funzionano comunque: il blocco in conflitto viene saltato dal codice (errore 23P01).
DELETE FROM busy_blocks b USING busy_blocks a
  WHERE a.staff_id = b.staff_id AND a.during && b.during AND a.id < b.id;
ALTER TABLE busy_blocks DROP CONSTRAINT IF EXISTS busy_blocks_no_overlap;
ALTER TABLE busy_blocks ADD CONSTRAINT busy_blocks_no_overlap
  EXCLUDE USING gist (staff_id WITH =, during WITH &&);
