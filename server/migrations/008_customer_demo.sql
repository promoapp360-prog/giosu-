-- Spazio dimostrativo separato: nessun collegamento a clienti o appuntamenti reali.
CREATE TABLE customer_demo_sessions (
  token_hash TEXT PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  state JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX customer_demo_expiry ON customer_demo_sessions(expires_at);
