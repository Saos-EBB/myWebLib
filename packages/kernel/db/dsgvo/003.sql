-- Löschung (Art. 17): Aufträge als Nachweis, dass und wann gelöscht wurde
-- Nach der Löschung bleibt nur die zufällige nutzer_id, keine weiteren Personendaten.
CREATE TABLE loeschauftraege (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    nutzer_id uuid        NOT NULL,
    status    text        NOT NULL DEFAULT 'wartet' CHECK (status IN ('wartet', 'fertig')),
    erstellt  timestamptz NOT NULL DEFAULT now(),
    fertig    timestamptz,
    -- letzter Fehler (Modulname + Meldung); der Job versucht es erneut, jedes loeschen() ist idempotent
    fehler    text,
    -- Module in der Reihenfolge, in der sie gelöscht haben
    module    text[]      NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX loeschauftraege_ein_wartender ON loeschauftraege (nutzer_id) WHERE status = 'wartet';

GRANT SELECT, INSERT, UPDATE, DELETE ON loeschauftraege TO dsgvo;
