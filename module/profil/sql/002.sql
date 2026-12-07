-- Profilbild über das Modul medien (Handoff module/profil, Schritt 2)
-- profil fragt medien nie ab. Was es über Bilder weiß, kommt aus dem Event medien.hochgeladen (Snapshot):
-- Besitzer für die Prüfung beim Setzen, Variantennamen für die URLs /medien/<id>/<variante>.
CREATE TABLE bilder (
    medien_id uuid   PRIMARY KEY,
    besitzer  uuid   NOT NULL,
    varianten text[] NOT NULL
);
CREATE INDEX bilder_besitzer ON bilder (besitzer);

-- Gewünschtes Bild, dessen medien.hochgeladen noch nicht da ist (Varianten laufen als Job).
-- Der Hörer setzt es, sobald das Event mit passendem Besitzer kommt.
ALTER TABLE profile ADD COLUMN bild_wartet uuid;

GRANT SELECT, INSERT, UPDATE, DELETE ON bilder TO profil;
