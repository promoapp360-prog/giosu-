-- Conserva le righe originali dell'esportazione Treatwell senza trasformarle in
-- appuntamenti, vendite o consensi attivi.
CREATE TABLE customer_import_batches (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source='treatwell'),
  content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  source_columns TEXT[] NOT NULL,
  record_count INT NOT NULL CHECK (record_count > 0),
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source, content_sha256)
);

CREATE TABLE customer_import_records (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  batch_id BIGINT NOT NULL REFERENCES customer_import_batches(id) ON DELETE CASCADE,
  customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  row_number INT NOT NULL CHECK (row_number > 0),
  source_customer_id TEXT,
  acquisition_date DATE,
  source_data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, row_number)
);

CREATE INDEX customer_import_records_customer_idx
  ON customer_import_records(tenant_id, customer_id);
CREATE INDEX customer_import_records_source_id_idx
  ON customer_import_records(tenant_id, source_customer_id)
  WHERE source_customer_id IS NOT NULL;
