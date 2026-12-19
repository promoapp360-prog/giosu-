-- Sede dei clienti (uno o più saloni) e importazione dei clienti dal vecchio gestionale B-Vanity.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS location_ids INT[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS customers_location_ids_idx ON customers USING gin (location_ids);

ALTER TABLE customer_import_batches DROP CONSTRAINT IF EXISTS customer_import_batches_source_check;
ALTER TABLE customer_import_batches ADD CONSTRAINT customer_import_batches_source_check CHECK (source IN ('treatwell', 'bvanity'));
