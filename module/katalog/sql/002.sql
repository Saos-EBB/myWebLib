-- Katalog: Optionen (Merkmale der Varianten) und Pfand (U-s2, allgemein für Produkte mit Auswahl wie Farbe oder Ausstattung).
-- optionen: [{ schluessel, label, werte: [{ wert, label, farbe? }] }], im Code geprüft (zod). merkmale je Variante: { schluessel: wert }.
-- Produkte ohne Optionen behalten flache Varianten (merkmale = '{}').
ALTER TABLE produkte
    ADD COLUMN optionen   jsonb   NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(optionen) = 'array'),
    ADD COLUMN pfand_cent integer CHECK (pfand_cent IS NULL OR pfand_cent > 0);
ALTER TABLE varianten
    ADD COLUMN merkmale jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(merkmale) = 'object');
-- Zwei Varianten eines Produkts mit denselben Merkmalen gäbe es nicht auswählbar zweimal.
CREATE UNIQUE INDEX varianten_merkmale ON varianten (produkt_id, merkmale) WHERE merkmale <> '{}'::jsonb;
