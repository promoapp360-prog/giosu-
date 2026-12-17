-- Il salone deve poter sovrapporre appuntamenti sullo stesso operatore dal gestionale (doppioni).
-- Le prenotazioni online restano protette da advisory lock + controllo applicativo su busy_blocks.
ALTER TABLE busy_blocks DROP CONSTRAINT IF EXISTS busy_blocks_no_overlap;
