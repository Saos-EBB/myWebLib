-- Seiten aus Blöcken (Handoff module/inhalte.md)
-- pfad: ein Segment wie in den Routen (a-z 0-9 -), die Startseite steht in der Config.
-- bloecke prüft das Modul mit zod (src/bloecke.ts); die DB prüft nur, dass es ein Array ist.
CREATE TABLE seiten (
    pfad            text        PRIMARY KEY CHECK (pfad ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
    titel           text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 200),
    beschreibung    text        NOT NULL DEFAULT '' CHECK (length(beschreibung) <= 300),
    bloecke         jsonb       NOT NULL CHECK (jsonb_typeof(bloecke) = 'array'),
    veroeffentlicht boolean     NOT NULL DEFAULT false,
    version         integer     NOT NULL DEFAULT 1 CHECK (version > 0),
    geaendert       timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON seiten TO inhalte;
