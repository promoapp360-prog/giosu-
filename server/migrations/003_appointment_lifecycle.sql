-- Solo aggiunte: nessuna conversione di appuntamenti, incassi o utenti esistenti.
-- Base usa il ruolo storage operator e un livello esplicito: il CHECK storico resta intatto.
ALTER TABLE users ADD COLUMN access_level TEXT CHECK (access_level IS NULL OR access_level = 'base');
ALTER TABLE appointment_services ADD COLUMN staff_id INT REFERENCES staff(id);
ALTER TABLE appointment_services ADD COLUMN processing_start_snapshot INT;
ALTER TABLE appointment_services ADD COLUMN processing_snapshot INT;
ALTER TABLE appointment_services ADD COLUMN buffer_snapshot INT;
ALTER TABLE sales ADD COLUMN refunded_cents INT NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0);
ALTER TABLE sales ADD COLUMN fully_refunded_at TIMESTAMPTZ;

CREATE TABLE sale_refunds (
  id SERIAL PRIMARY KEY,
  tenant_id INT NOT NULL REFERENCES tenants(id),
  sale_id INT NOT NULL REFERENCES sales(id),
  cash_session_id INT NOT NULL REFERENCES cash_sessions(id),
  user_id INT NOT NULL REFERENCES users(id),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  method TEXT NOT NULL CHECK (method IN ('contanti','carta','giftcard')),
  gift_card_id INT REFERENCES gift_cards(id),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  request_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, request_key)
);
CREATE INDEX sale_refunds_sale ON sale_refunds(tenant_id, sale_id);

CREATE TABLE cash_movements (
  id SERIAL PRIMARY KEY,
  tenant_id INT NOT NULL REFERENCES tenants(id),
  cash_session_id INT NOT NULL REFERENCES cash_sessions(id),
  user_id INT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('versamento','prelievo','spesa','rimborso')),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  refund_id INT UNIQUE REFERENCES sale_refunds(id),
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cash_movements_session ON cash_movements(tenant_id, cash_session_id);

CREATE TABLE quote_sequences (
  tenant_id INT PRIMARY KEY REFERENCES tenants(id),
  last_number INT NOT NULL CHECK (last_number > 0)
);
CREATE TABLE appointment_quotes (
  id SERIAL PRIMARY KEY,
  tenant_id INT NOT NULL REFERENCES tenants(id),
  appointment_id INT NOT NULL REFERENCES appointments(id),
  sequence_number INT NOT NULL,
  document_number TEXT NOT NULL,
  created_by INT NOT NULL REFERENCES users(id),
  rows JSONB NOT NULL,
  discount_cents INT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INT NOT NULL CHECK (total_cents >= 0),
  status TEXT NOT NULL DEFAULT 'emesso' CHECK (status IN ('emesso','annullato')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  UNIQUE (tenant_id, sequence_number)
);
CREATE INDEX appointment_quotes_appt ON appointment_quotes(tenant_id, appointment_id);
