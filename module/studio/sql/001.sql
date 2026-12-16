-- Entwürfe und Versionen des Owner-Editors (docs/kernel/module/studio.md)
-- art: `seite` (Pfad Pflicht, wie in inhalte) oder `stil` (Farben/Layout, genau ein Entwurf, Pfad NULL).
-- inhalt ist jsonb; geprüft wird im Modul (inhalte-Port für Blöcke, stil.ts für den Stil).
CREATE TABLE entwuerfe (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    art       text        NOT NULL CHECK (art IN ('seite', 'stil')),
    pfad      text        CHECK (pfad IS NULL OR pfad ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
    inhalt    jsonb       NOT NULL CHECK (jsonb_typeof(inhalt) = 'object'),
    -- optimistisches Sperren: jedes Speichern zählt hoch, ein veralteter Stand gibt 409
    stand     integer     NOT NULL DEFAULT 1 CHECK (stand > 0),
    autor_id  uuid,
    geaendert timestamptz NOT NULL DEFAULT now(),
    CHECK ((art = 'seite' AND pfad IS NOT NULL) OR (art = 'stil' AND pfad IS NULL))
);
CREATE UNIQUE INDEX entwuerfe_eindeutig ON entwuerfe (art, coalesce(pfad, ''));

-- Nur anfügen. Einzige Ausnahme: `freigegeben_von` wird bei der Löschung einer Person NULL (DSGVO).
CREATE TABLE versionen (
    id              bigserial   PRIMARY KEY,
    art             text        NOT NULL CHECK (art IN ('seite', 'stil')),
    pfad            text        CHECK (pfad IS NULL OR pfad ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
    inhalt          jsonb       NOT NULL CHECK (jsonb_typeof(inhalt) = 'object'),
    freigegeben_von uuid,
    freigegeben_am  timestamptz NOT NULL DEFAULT now(),
    -- beim Zurückrollen: die Version, deren Inhalt neu freigegeben wurde
    aus_version     bigint      REFERENCES versionen (id),
    CHECK ((art = 'seite' AND pfad IS NOT NULL) OR (art = 'stil' AND pfad IS NULL))
);
CREATE INDEX versionen_verlauf ON versionen (art, pfad, id DESC);

GRANT SELECT, INSERT, UPDATE ON entwuerfe TO studio;
GRANT SELECT, INSERT ON versionen TO studio;
GRANT UPDATE (freigegeben_von) ON versionen TO studio;
GRANT USAGE ON SEQUENCE versionen_id_seq TO studio;
