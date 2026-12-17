-- Relazioni bidirezionali usate per suggerire servizi da prenotare insieme.
CREATE TABLE service_relations (
  service_id INT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  related_service_id INT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (service_id, related_service_id),
  CHECK (service_id <> related_service_id)
);

CREATE INDEX service_relations_related_idx
  ON service_relations(related_service_id, service_id);
