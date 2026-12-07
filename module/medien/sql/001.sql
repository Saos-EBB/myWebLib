-- Medien: Metadaten, die Dateien liegen im Speicher (Handoff module/medien)
CREATE TABLE medien (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Nutzer-ID aus dem Kernel (konto), kein Fremdschlüssel über Schemas
    besitzer  uuid        NOT NULL,
    -- erkannter Typ (Magic Bytes), nicht der vom Browser behauptete
    typ       text        NOT NULL,
    bytes     integer     NOT NULL CHECK (bytes > 0),
    status    text        NOT NULL DEFAULT 'wartet' CHECK (status IN ('wartet', 'fertig', 'fehler')),
    -- Name der Variante → { typ, bytes, breite? }. Nur was hier steht, wird ausgeliefert.
    varianten jsonb       NOT NULL DEFAULT '{}',
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX medien_besitzer ON medien (besitzer);

GRANT SELECT, INSERT, UPDATE, DELETE ON medien TO medien;
