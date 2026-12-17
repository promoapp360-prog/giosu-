-- Estensione additiva anagrafica servizi, abilitazioni online per operatore e trattamenti obbligatori correlati.
-- Nessuna cancellazione o rinomina di tabelle o colonne esistenti.

ALTER TABLE services ADD COLUMN IF NOT EXISTS short_name TEXT;
ALTER TABLE services ADD COLUMN IF NOT EXISTS color TEXT;
ALTER TABLE services ADD COLUMN IF NOT EXISTS gender TEXT NOT NULL DEFAULT 'donna'
  CHECK (gender IN ('donna', 'uomo', 'unisex'));
ALTER TABLE services ADD COLUMN IF NOT EXISTS has_variants BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE services ADD COLUMN IF NOT EXISTS variants JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE services ADD COLUMN IF NOT EXISTS package_only BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE services ADD COLUMN IF NOT EXISTS quick_pick BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE services ADD COLUMN IF NOT EXISTS staff_restricted BOOLEAN NOT NULL DEFAULT false;

UPDATE services SET gender = 'uomo' WHERE audience = 'uomo' AND gender = 'donna';

ALTER TABLE staff_services ADD COLUMN IF NOT EXISTS online_bookable BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS service_mandatory_relations (
  service_id INT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  required_service_id INT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  sort INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (service_id, required_service_id),
  CHECK (service_id <> required_service_id)
);

CREATE INDEX IF NOT EXISTS service_mandatory_relations_req_idx
  ON service_mandatory_relations(required_service_id, service_id);
