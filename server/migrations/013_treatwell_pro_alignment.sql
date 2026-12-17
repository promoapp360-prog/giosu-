-- Estensione additiva allineamento Treatwell Pro:
-- codici prenotazione/ordine e fee su appuntamenti; flag e motivo blacklist su clienti.
-- Nessuna cancellazione o rinomina di tabelle o colonne esistenti.

ALTER TABLE appointments ADD COLUMN IF NOT EXISTS order_code TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS booking_code TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS fee_percent NUMERIC(5,2);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS is_blacklist BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS blacklist_reason TEXT;
