-- Secondo promemoria automatico (2 ore prima dell'appuntamento)
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS reminder_2h_sent_at TIMESTAMPTZ;
