-- Estensioni additive; nessuna conversione di vendite o pagamenti storici.
ALTER TABLE sales
  ADD COLUMN version INT NOT NULL DEFAULT 1,
  ADD COLUMN discount_percent NUMERIC(5,2) CHECK(discount_percent BETWEEN 0 AND 100),
  ADD COLUMN discount_value_cents INT CHECK(discount_value_cents >= 0),
  ADD COLUMN receipt_snapshot JSONB,
  ADD COLUMN close_request_key TEXT,
  ADD COLUMN close_request_hash TEXT;
CREATE UNIQUE INDEX ON sales(tenant_id,close_request_key) WHERE close_request_key IS NOT NULL;
ALTER TABLE sale_items
  ADD COLUMN original_unit_cents INT,
  ADD COLUMN discount_percent NUMERIC(5,2) CHECK(discount_percent BETWEEN 0 AND 100),
  ADD COLUMN discount_value_cents INT CHECK(discount_value_cents >= 0);
ALTER TABLE payments
  ADD COLUMN tendered_cents INT CHECK(tendered_cents >= amount_cents),
  ADD COLUMN change_cents INT CHECK(change_cents >= 0);
ALTER TABLE cash_movements ADD COLUMN request_key TEXT;
CREATE UNIQUE INDEX ON cash_movements(tenant_id,request_key) WHERE request_key IS NOT NULL;
ALTER TABLE expenses ADD COLUMN cash_movement_id INT UNIQUE REFERENCES cash_movements(id);
CREATE INDEX ON sale_refunds(tenant_id,created_at);
CREATE TABLE receipt_deliveries(
  id SERIAL PRIMARY KEY,
  tenant_id INT NOT NULL REFERENCES tenants(id),
  sale_id INT NOT NULL REFERENCES sales(id),
  user_id INT NOT NULL REFERENCES users(id),
  request_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_preparazione' CHECK(status IN('in_preparazione','inviata','fallita','incerta')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,request_key)
);
