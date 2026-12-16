-- CalDAV-Spiegel: welcher Termin liegt als Kopie im verbundenen Kalender (nur App → Server).
-- Bewusst ohne Fremdschlüssel auf termine: eine Zeile ohne Termin heißt „Kopie auf dem Server löschen“.
CREATE TABLE caldav_objekte (
    termin_id uuid        PRIMARY KEY,
    besitzer  uuid        NOT NULL,
    -- Name des Objekts in der Sammlung (`<id>.ics`), die Adresse der Sammlung steht in der Config
    href      text        NOT NULL,
    -- termine.geaendert beim letzten erfolgreichen PUT
    stand     timestamptz NOT NULL
);
CREATE INDEX caldav_objekte_besitzer ON caldav_objekte (besitzer);

GRANT SELECT, INSERT, UPDATE, DELETE ON caldav_objekte TO kalender;
