-- Rollen als Bündel von Rechten, Owner für den ersten Nutzer aus /setup
-- Rechte sind Namen aus den Manifesten (`<modul>.<aktion>`); was kein aktives Modul mehr hat, ignoriert der Kernel.
CREATE TABLE rollen (
    name   text   PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9-]{1,30}$'),
    rechte text[] NOT NULL DEFAULT '{}',
    -- owner hat immer alle Rechte, rechte bleibt dort leer
    CHECK (name <> 'owner' OR rechte = '{}')
);
INSERT INTO rollen (name) VALUES ('owner');

CREATE TABLE nutzer_rollen (
    nutzer_id uuid NOT NULL REFERENCES nutzer (id) ON DELETE CASCADE,
    rolle     text NOT NULL REFERENCES rollen (name) ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY (nutzer_id, rolle)
);
CREATE INDEX nutzer_rollen_rolle ON nutzer_rollen (rolle);

GRANT SELECT, INSERT, UPDATE, DELETE ON rollen, nutzer_rollen TO konto;
