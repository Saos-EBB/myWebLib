-- Anfragen aus dem Kontaktformular (Handoff module/kontakt.md, Schritt 1)
-- nutzer_id nur, wenn die Person beim Senden angemeldet war: darüber laufen Export und Löschen (Art. 15/17).
-- Anonyme Anfragen löscht der Fristen-Job (Schritt 3).
CREATE TABLE anfragen (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name      text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    email     text        NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
    telefon   text        CHECK (length(telefon) <= 50),
    nachricht text        NOT NULL CHECK (length(nachricht) BETWEEN 1 AND 5000),
    nutzer_id uuid,
    status    text        NOT NULL DEFAULT 'neu' CHECK (status IN ('neu', 'beantwortet', 'abgeschlossen')),
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX anfragen_nutzer ON anfragen (nutzer_id) WHERE nutzer_id IS NOT NULL;
CREATE INDEX anfragen_erstellt ON anfragen (erstellt);

GRANT SELECT, INSERT, UPDATE, DELETE ON anfragen TO kontakt;
