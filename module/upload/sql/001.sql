-- Upload: Metadaten, die Dateien liegen außerhalb des Webroots (module/upload)
CREATE TABLE dateien (
    id           uuid        PRIMARY KEY,
    -- Name des Formulars aus der Config
    formular     text        NOT NULL,
    -- Name aus dem Browser, nur zur Anzeige; nie Teil eines Pfads
    originalname text        NOT NULL,
    -- erkannter Typ (Magic Bytes)
    typ          text        NOT NULL,
    groesse      integer     NOT NULL CHECK (groesse > 0),
    -- SHA-256 der gespeicherten Bytes (nach dem Neukodieren von Bildern)
    sha256       text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    -- Nutzer-ID aus dem Kernel (konto), kein Fremdschlüssel über Schemas
    besitzer     uuid        NOT NULL,
    erstellt     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dateien_besitzer ON dateien (besitzer);

GRANT SELECT, INSERT, UPDATE, DELETE ON dateien TO upload;
