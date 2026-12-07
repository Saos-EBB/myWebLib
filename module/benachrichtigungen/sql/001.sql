-- Benachrichtigungen für die Glocke (Handoff module/benachrichtigungen, Schritt 1)
-- user_id ist die Konto-ID ohne Fremdschlüssel (Schema konto ist fremd).
CREATE TABLE benachrichtigungen (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL,
    -- Event, das sie ausgelöst hat, z. B. support.antwort
    typ         text        NOT NULL CHECK (typ ~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$'),
    -- Worum es geht (z. B. Ticket-ID): ungelesene zum selben Bezug werden zusammengeführt.
    bezug       text        NOT NULL CHECK (length(bezug) BETWEEN 1 AND 200),
    daten       jsonb       NOT NULL DEFAULT '{}',
    erstellt    timestamptz NOT NULL DEFAULT now(),
    aktualisiert timestamptz NOT NULL DEFAULT now(),
    gelesen     timestamptz
);
-- Höchstens eine ungelesene je Person, Typ und Bezug.
CREATE UNIQUE INDEX benachrichtigungen_offen ON benachrichtigungen (user_id, typ, bezug) WHERE gelesen IS NULL;
CREATE INDEX benachrichtigungen_user ON benachrichtigungen (user_id, aktualisiert DESC);
CREATE INDEX benachrichtigungen_alt ON benachrichtigungen (aktualisiert);

GRANT SELECT, INSERT, UPDATE, DELETE ON benachrichtigungen TO benachrichtigungen;
