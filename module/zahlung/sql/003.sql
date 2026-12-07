-- Erstattungen (zahlung Schritt 3)
-- Zahlung beim Anbieter, auf die erstattet wird (Stripe payment_intent pi_…)
ALTER TABLE zahlungen ADD COLUMN zahlungs_ref text;

CREATE TABLE erstattungen (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    zahlung_id  uuid        NOT NULL REFERENCES zahlungen (id),
    betrag_cent integer     NOT NULL CHECK (betrag_cent > 0),
    -- Freitext für den Nachweis, keine Personendaten hineinschreiben
    grund       text        NOT NULL CHECK (length(grund) BETWEEN 1 AND 500),
    -- Gleicher Schlüssel = dieselbe Erstattung (Doppelklick, Event doppelt, Wiederholung)
    schluessel  text        NOT NULL UNIQUE CHECK (length(schluessel) BETWEEN 1 AND 200),
    quelle      text        NOT NULL CHECK (quelle IN ('admin', 'reklamation', 'extern')),
    status      text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'erledigt', 'fehlgeschlagen')),
    -- Erstattung beim Anbieter (Stripe re_…)
    anbieter_id text        UNIQUE,
    erstellt    timestamptz NOT NULL DEFAULT now(),
    geaendert   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX erstattungen_zahlung ON erstattungen (zahlung_id);
CREATE INDEX erstattungen_offen ON erstattungen (erstellt) WHERE status = 'offen';

GRANT SELECT, INSERT, UPDATE ON erstattungen TO zahlung;
