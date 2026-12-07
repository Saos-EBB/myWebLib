-- Suchindex mit Trigrammen (Handoff module/suche)
-- pg_trgm ist eine „trusted“ Erweiterung: der Eigentümer der DB (mylib_migrator) darf sie anlegen, kein Superuser nötig.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA suche;

CREATE TABLE eintraege (
    -- Quelle: Modul und dessen ID (Text, weil jedes Modul andere IDs hat)
    modul        text        NOT NULL CHECK (modul ~ '^[a-z][a-z0-9-]{1,30}$'),
    ref_id       text        NOT NULL CHECK (length(ref_id) BETWEEN 1 AND 200),
    titel        text        NOT NULL,
    text         text        NOT NULL DEFAULT '',
    -- Pfad, unter dem der Treffer zu sehen ist (nur relative Pfade, kein fremder Link)
    pfad         text        NOT NULL CHECK (pfad ~ '^/[^/]'),
    -- 'oeffentlich' oder ein Recht '<modul>.<aktion>', das der Nutzer haben muss
    sichtbarkeit text        NOT NULL CHECK (sichtbarkeit = 'oeffentlich' OR sichtbarkeit ~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$'),
    -- gesetzt bei privaten Einträgen: nur der Besitzer findet sie; außerdem für Export/Löschen
    besitzer     uuid,
    aktualisiert timestamptz NOT NULL DEFAULT now(),
    such_text    text        GENERATED ALWAYS AS (lower(titel || ' ' || text)) STORED,
    PRIMARY KEY (modul, ref_id)
);
CREATE INDEX eintraege_trgm ON eintraege USING gin (such_text gin_trgm_ops);
CREATE INDEX eintraege_besitzer ON eintraege (besitzer) WHERE besitzer IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON eintraege TO suche;
