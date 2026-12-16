-- Schnappschüsse aus Events und Zustimmung (Handoff module/board)
-- Autoren: aus profil.geaendert (kein Fremdschlüssel, kein Zugriff auf das Schema profil).
CREATE TABLE autoren (
    user_id        uuid PRIMARY KEY,
    anzeigename    text NOT NULL,
    bild_medien_id uuid,
    sichtbarkeit   text NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet', 'privat'))
);

-- Sperren aus moderation.gesperrt; aktiv ist bis IS NULL OR bis > now() (abgelaufene sendet moderation nicht).
CREATE TABLE sperren (
    user_id uuid PRIMARY KEY,
    bis     timestamptz
);

-- Einmalige Zustimmung, dass öffentliche Beiträge ohne Anmeldung lesbar sind.
CREATE TABLE zustimmungen (
    user_id uuid        PRIMARY KEY,
    am      timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON autoren, sperren, zustimmungen TO board;
