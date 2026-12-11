-- A2v: Ergebnis des Virenscans. NULL = kein Scan gebucht (Verhalten wie vorher); sonst ist die Datei nur bei 'sauber' abrufbar.
ALTER TABLE dateien ADD COLUMN scan text CHECK (scan IN ('ungeprueft', 'sauber', 'infiziert', 'fehler'));
-- Nachholen: nur offene Scans
CREATE INDEX dateien_scan_offen ON dateien (erstellt) WHERE scan = 'ungeprueft';
