-- Meldungen über Nutzer oder Inhalte (Handoff module/moderation, Schritt 1)
-- melder_id/gemeldet_id sind Konto-IDs ohne Fremdschlüssel (Schema konto ist fremd); Aufräumen über konto.geloescht.
CREATE TABLE meldungen (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    melder_id      uuid        NOT NULL,
    gemeldet_id    uuid        NOT NULL CHECK (gemeldet_id <> melder_id),
    -- woher die Meldung kommt (Modulname, z. B. profil, chat) und welcher Inhalt; beides optional
    quelle         text        CHECK (quelle ~ '^[a-z][a-z0-9-]{1,30}$'),
    inhalt_id      uuid,
    grund          text        NOT NULL CHECK (grund ~ '^[a-z][a-z0-9_]{0,29}$'),
    text           text        NOT NULL DEFAULT '' CHECK (length(text) <= 2000),
    status         text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'erledigt', 'verworfen')),
    erstellt       timestamptz NOT NULL DEFAULT now(),
    bearbeitet_von uuid,
    bearbeitet     timestamptz,
    notiz          text        CHECK (length(notiz) <= 2000),
    CHECK ((status = 'offen') = (bearbeitet IS NULL))
);
-- Dieselbe Person meldet denselben Inhalt nur einmal, solange die Meldung offen ist.
CREATE UNIQUE INDEX meldungen_einmal ON meldungen (melder_id, gemeldet_id, COALESCE(quelle, ''), COALESCE(inhalt_id, '00000000-0000-0000-0000-000000000000')) WHERE status = 'offen';
CREATE INDEX meldungen_gemeldet ON meldungen (gemeldet_id);
CREATE INDEX meldungen_status ON meldungen (status, erstellt);

GRANT SELECT, INSERT, UPDATE, DELETE ON meldungen TO moderation;
