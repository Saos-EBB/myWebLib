-- Termine und iCal-Abos (Handoff module/kalender)
CREATE TABLE termine (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Nutzer-ID aus dem Kernel (konto), kein Fremdschlüssel über Schemas
    besitzer     uuid        NOT NULL,
    titel        text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 200),
    ort          text        NOT NULL DEFAULT '',
    beschreibung text        NOT NULL DEFAULT '',
    teilnehmer   text[]      NOT NULL DEFAULT '{}',
    -- Zeitpunkte absolut (UTC); die Zeitzone braucht nur die Anzeige und der Sommerzeitwechsel bei Wiederholungen
    beginn       timestamptz NOT NULL,
    ende         timestamptz NOT NULL,
    erstellt     timestamptz NOT NULL DEFAULT now(),
    geaendert    timestamptz NOT NULL DEFAULT now(),
    CHECK (ende >= beginn)
);
CREATE INDEX termine_besitzer_beginn ON termine (besitzer, beginn);

-- Geheimer Link für Kalender-Apps (iCal-Abo). In der DB nur der SHA-256 des Tokens.
CREATE TABLE ical_abos (
    besitzer   uuid        PRIMARY KEY,
    token_hash bytea       NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    erstellt   timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON termine, ical_abos TO kalender;
