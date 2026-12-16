-- Orte (N-orte): Städte mit Mittelpunkt für die Umkreissuche. Keine Personendaten, keine Spalte `mandant`.
-- Die Extension `postgis` legt ein Superuser an (sql/superuser.sql), der Migrator darf das nicht.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    RAISE EXCEPTION 'Extension postgis fehlt: sql/superuser.sql als Superuser ausführen';
  END IF;
END $$;
-- Typ und Funktionen von PostGIS liegen in public
GRANT USAGE ON SCHEMA public TO orte;

CREATE TABLE ort (
    id        bigint        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name      text          NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    land      text          NOT NULL CHECK (length(land) BETWEEN 1 AND 100),
    region    text          NULL,
    einwohner integer       NULL CHECK (einwohner >= 0),
    lat       numeric(9,6)  NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng       numeric(9,6)  NOT NULL CHECK (lng BETWEEN -180 AND 180),
    hauptstadt boolean      NOT NULL DEFAULT false,
    -- Schreibt nur der Import: ST_MakePoint(lng, lat), Länge zuerst.
    punkt     public.geography(Point, 4326) NOT NULL,
    -- fester Schlüssel für den Upsert: IDs bleiben über Importe gleich (Nutzer-Module speichern nur ortId)
    UNIQUE (land, name, lat, lng)
);
CREATE INDEX ort_punkt ON ort USING gist (punkt);

-- Kein DELETE: verschwindet eine Zeile aus der Quelle, bleibt der Ort, damit gespeicherte ortId gültig bleiben.
GRANT SELECT, INSERT, UPDATE ON ort TO orte;
