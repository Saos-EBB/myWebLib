-- Ausgaben (Handoff module/newsletter.md, Schritt 2). Versand: Job `versand`, je Empfänger eine Mail mit Schlüssel
-- ausgabe-<id>-<abonnent>: ein doppelter Job verschickt nichts doppelt.
CREATE TABLE ausgaben (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    betreff    text        NOT NULL CHECK (length(betreff) BETWEEN 1 AND 200),
    text       text        NOT NULL CHECK (length(text) BETWEEN 1 AND 50000),
    erstellt   timestamptz NOT NULL DEFAULT now(),
    versendet  timestamptz,
    empfaenger integer     CHECK (empfaenger >= 0)
);

GRANT SELECT, INSERT, UPDATE ON ausgaben TO newsletter;
