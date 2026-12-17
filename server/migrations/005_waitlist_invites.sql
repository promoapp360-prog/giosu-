CREATE TABLE waitlist_invites (
  id             SERIAL PRIMARY KEY,
  tenant_id      INT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  waitlist_id    INT NOT NULL REFERENCES waitlist(id) ON DELETE CASCADE,
  token_hash     TEXT NOT NULL UNIQUE,
  slot_starts_at TIMESTAMPTZ NOT NULL,
  staff_id       INT NOT NULL REFERENCES staff(id),
  expires_at     TIMESTAMPTZ NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','accepted','expired','unavailable','failed')),
  appointment_id INT REFERENCES appointments(id) ON DELETE SET NULL,
  sent_at        TIMESTAMPTZ,
  responded_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX waitlist_invites_pending_entry
  ON waitlist_invites(tenant_id, waitlist_id) WHERE status='pending';
CREATE UNIQUE INDEX waitlist_invites_one_offer_per_slot
  ON waitlist_invites(tenant_id, waitlist_id, slot_starts_at, staff_id);
CREATE UNIQUE INDEX waitlist_invites_pending_slot
  ON waitlist_invites(tenant_id, slot_starts_at, staff_id) WHERE status='pending';
CREATE INDEX waitlist_invites_expiry
  ON waitlist_invites(tenant_id, expires_at) WHERE status='pending';
