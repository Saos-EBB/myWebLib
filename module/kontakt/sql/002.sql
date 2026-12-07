-- Angebote zu Anfragen (Handoff module/kontakt.md, Schritt 2): Anfrage → Angebot → angenommen/abgelehnt.
-- Annehmen/Ablehnen trägt der Betrieb ein (Antwort kommt per Mail/Telefon), kein öffentlicher Link.
CREATE TABLE angebote (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    anfrage_id  uuid        NOT NULL REFERENCES anfragen (id) ON DELETE CASCADE,
    text        text        NOT NULL CHECK (length(text) BETWEEN 1 AND 10000),
    betrag_cent integer     CHECK (betrag_cent >= 0),
    status      text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'angenommen', 'abgelehnt')),
    erstellt    timestamptz NOT NULL DEFAULT now(),
    entschieden timestamptz,
    CHECK ((status = 'offen') = (entschieden IS NULL))
);
CREATE INDEX angebote_anfrage ON angebote (anfrage_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON angebote TO kontakt;
