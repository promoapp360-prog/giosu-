-- Estensione additiva: i servizi esistenti mantengono prezzo, tempi e comportamento.
ALTER TABLE services ADD COLUMN operator_pricing_only BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE service_operator_prices (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,service_id,staff_id)
);
-- Solo metadati di compatibilità per righe storiche prive degli snapshot introdotti
-- successivamente: gli appuntamenti originali non vengono riscritti.
CREATE TABLE appointment_service_timings (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  appointment_service_id INTEGER NOT NULL REFERENCES appointment_services(id) ON DELETE CASCADE,
  processing_start_min INTEGER NOT NULL CHECK(processing_start_min>=0),
  processing_min INTEGER NOT NULL CHECK(processing_min>=0),
  buffer_min INTEGER NOT NULL CHECK(buffer_min>=0),
  PRIMARY KEY(tenant_id,appointment_service_id)
);
