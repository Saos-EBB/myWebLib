-- Belege (A5): erkannte Rechnungsdaten je hochgeladener Datei. Beträge als ganze Cent (integer, höchstens ±21 Mio. EUR).
CREATE TABLE beleg (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Datei im Modul upload (kein Fremdschlüssel über Schemas); je Datei höchstens ein Beleg (Idempotenz)
    upload_id      uuid        NOT NULL UNIQUE,
    -- Besitzer der Datei (Nutzer-ID), für Export und Löschen
    besitzer       uuid        NOT NULL,
    status         text        NOT NULL DEFAULT 'neu' CHECK (status IN ('neu','erkannt','pruefen','braucht_bild','bestaetigt')),
    -- xml (Stufe 1), text (Stufe 2) oder leer
    quelle         text        CHECK (quelle IN ('xml','text')),
    -- bei `pruefen`: warum (kurze Codes, keine Dokumentinhalte)
    grund          text,
    lieferant      text        CHECK (length(lieferant) <= 300),
    rechnungsnummer text       CHECK (length(rechnungsnummer) <= 100),
    datum          date,
    netto_cent     integer,
    ust_cent       integer,
    brutto_cent    integer,
    waehrung       text        CHECK (waehrung ~ '^[A-Z]{3}$'),
    uid            text        CHECK (length(uid) <= 20),
    bestaetigt_von uuid,
    erstellt       timestamptz NOT NULL DEFAULT now(),
    aktualisiert   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX beleg_status ON beleg (status, erstellt);
CREATE INDEX beleg_besitzer ON beleg (besitzer);

GRANT SELECT, INSERT, UPDATE, DELETE ON beleg TO belege;
