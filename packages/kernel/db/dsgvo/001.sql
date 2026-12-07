-- Einwilligungen (Consent) mit Version und Zeit, nur anhängen
-- Jede Änderung ist eine neue Zeile: der Nachweis (Art. 7 Abs. 1), wann wer welcher Version zugestimmt oder widerrufen hat.
-- Keine Fremdschlüssel ins Schema konto: Module speichern nur die ID.
CREATE TABLE einwilligungen (
    id        bigserial   PRIMARY KEY,
    nutzer_id uuid        NOT NULL,
    zweck     text        NOT NULL CHECK (zweck ~ '^[a-z][a-z0-9-]{1,40}$'),
    version   text        NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
    erteilt   boolean     NOT NULL,
    zeit      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX einwilligungen_nutzer ON einwilligungen (nutzer_id, zweck, id DESC);

-- Kein UPDATE: geändert wird nur durch eine neue Zeile. DELETE nur für die Löschung des Kontos (Art. 17).
GRANT SELECT, INSERT, DELETE ON einwilligungen TO dsgvo;
GRANT USAGE ON SEQUENCE einwilligungen_id_seq TO dsgvo;
