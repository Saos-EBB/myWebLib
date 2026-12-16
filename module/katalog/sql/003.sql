-- Katalog: Fertigungszeit (U-s3, allgemein für Stücke, die erst nach der Bestellung gefertigt werden).
-- NULL = sofort lieferbar bzw. unbekannt. Gesetzt heißt: wird auf Bestellung gefertigt, fertig in ca. n Tagen.
-- Sinnvoll nur bei unbegrenztem Bestand (bestand IS NULL); das prüft der Code (400), nicht die Tabelle.
ALTER TABLE produkte
    ADD COLUMN fertigung_tage integer CHECK (fertigung_tage IS NULL OR (fertigung_tage BETWEEN 1 AND 365));
