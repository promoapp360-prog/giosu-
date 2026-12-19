-- Contatore dei promemoria WhatsApp mandati a mano dalla scheda/agenda (come su B-Vanity)
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS wa_reminders integer NOT NULL DEFAULT 0;
