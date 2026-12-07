-- Auskunft (Art. 15): Export-Aufträge mit fertiger ZIP-Datei, 7 Tage abrufbar
CREATE TABLE exporte (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    nutzer_id uuid        NOT NULL,
    status    text        NOT NULL DEFAULT 'wartet' CHECK (status IN ('wartet', 'fertig', 'fehler')),
    erstellt  timestamptz NOT NULL DEFAULT now(),
    fertig    timestamptz,
    ablauf    timestamptz,
    datei     bytea,
    fehler    text,
    CHECK ((status = 'fertig') = (datei IS NOT NULL))
);
-- Höchstens ein wartender Auftrag je Nutzer
CREATE UNIQUE INDEX exporte_ein_wartender ON exporte (nutzer_id) WHERE status = 'wartet';
CREATE INDEX exporte_nutzer ON exporte (nutzer_id, erstellt DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON exporte TO dsgvo;
