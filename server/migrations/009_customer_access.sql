-- Account e sessioni cliente indipendenti dall'autenticazione amministrativa.
CREATE TABLE customer_accounts (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (email=lower(email)),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,email)
);
CREATE TABLE customer_booking_access (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  appointment_id INTEGER NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
  account_id BIGINT REFERENCES customer_accounts(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  request_key TEXT,
  request_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,request_key)
);
CREATE INDEX customer_booking_account ON customer_booking_access(tenant_id,account_id);
CREATE TABLE customer_access_sessions (
  token_hash TEXT PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id BIGINT REFERENCES customer_accounts(id) ON DELETE CASCADE,
  booking_access_id BIGINT REFERENCES customer_booking_access(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((account_id IS NOT NULL)::int + (booking_access_id IS NOT NULL)::int = 1)
);
CREATE INDEX customer_access_expiry ON customer_access_sessions(expires_at);
CREATE TABLE customer_email_challenges (
  reference TEXT PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('register','reset','booking')),
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '15 minutes',
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX customer_challenge_limits ON customer_email_challenges(tenant_id,email,created_at);
