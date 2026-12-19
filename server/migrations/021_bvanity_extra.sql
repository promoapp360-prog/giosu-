-- Sede di prodotti e spese (magazzini separati per salone) e riferimento al vecchio gestionale per non duplicare le importazioni.
ALTER TABLE products ADD COLUMN IF NOT EXISTS location_id INT REFERENCES locations(id) ON DELETE SET NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS external_ref TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS location_id INT REFERENCES locations(id) ON DELETE SET NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS external_ref TEXT;
ALTER TABLE gift_cards ADD COLUMN IF NOT EXISTS external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS products_external_ref_idx ON products(tenant_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS expenses_external_ref_idx ON expenses(tenant_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gift_cards_external_ref_idx ON gift_cards(tenant_id, external_ref) WHERE external_ref IS NOT NULL;
