-- A5v: Bildmodell (Stufe 3) ergänzt die Quelle 'bild'. Bestehende Zeilen bleiben gültig.
ALTER TABLE beleg DROP CONSTRAINT beleg_quelle_check;
ALTER TABLE beleg ADD CONSTRAINT beleg_quelle_check CHECK (quelle IN ('xml','text','bild'));
