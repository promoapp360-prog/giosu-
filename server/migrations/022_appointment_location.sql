-- Sede dell'appuntamento sempre valorizzata quando si può dedurre:
-- dall'operatore (se lavora in una sola sede) oppure dal servizio (categorie "Sede · Nome" del listino diviso per sede).
-- Senza sede un appuntamento di un operatore che lavora in tutte e due le sedi compare in entrambe le agende.
CREATE OR REPLACE FUNCTION appointment_location_from_staff() RETURNS trigger AS $$
BEGIN
  IF NEW.location_id IS NULL AND NEW.staff_id IS NOT NULL THEN
    SELECT location_id INTO NEW.location_id FROM staff WHERE id = NEW.staff_id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS appointments_location_from_staff ON appointments;
CREATE TRIGGER appointments_location_from_staff BEFORE INSERT ON appointments
  FOR EACH ROW EXECUTE FUNCTION appointment_location_from_staff();

CREATE OR REPLACE FUNCTION appointment_location_from_service() RETURNS trigger AS $$
BEGIN
  UPDATE appointments a SET location_id = l.id
    FROM services s
    JOIN service_categories sc ON sc.id = s.category_id
    JOIN locations l ON l.tenant_id = sc.tenant_id
     AND lower(trim(regexp_replace(l.name, '^.*[–-]\s*', ''))) = lower(trim(split_part(sc.name, ' · ', 1)))
   WHERE a.id = NEW.appointment_id AND a.location_id IS NULL AND s.id = NEW.service_id AND position(' · ' IN sc.name) > 0;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS appointment_services_location ON appointment_services;
CREATE TRIGGER appointment_services_location AFTER INSERT ON appointment_services
  FOR EACH ROW WHEN (NEW.service_id IS NOT NULL) EXECUTE FUNCTION appointment_location_from_service();

-- Appuntamenti già presenti senza sede.
UPDATE appointments a SET location_id = st.location_id FROM staff st
 WHERE a.location_id IS NULL AND st.id = a.staff_id AND st.location_id IS NOT NULL;
UPDATE appointments a SET location_id = x.loc FROM (
  SELECT DISTINCT ON (aps.appointment_id) aps.appointment_id, l.id loc
    FROM appointment_services aps
    JOIN services s ON s.id = aps.service_id
    JOIN service_categories sc ON sc.id = s.category_id AND position(' · ' IN sc.name) > 0
    JOIN locations l ON l.tenant_id = sc.tenant_id
     AND lower(trim(regexp_replace(l.name, '^.*[–-]\s*', ''))) = lower(trim(split_part(sc.name, ' · ', 1)))
   ORDER BY aps.appointment_id, aps.id) x
 WHERE a.id = x.appointment_id AND a.location_id IS NULL;
