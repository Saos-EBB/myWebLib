-- Letzte Änderung einer Anfrage (Handoff module/kontakt.md, Schritt 3): ab hier läuft die Aufbewahrungsfrist.
ALTER TABLE anfragen ADD COLUMN aktualisiert timestamptz NOT NULL DEFAULT now();
UPDATE anfragen SET aktualisiert = erstellt;
CREATE INDEX anfragen_aktualisiert ON anfragen (aktualisiert);
