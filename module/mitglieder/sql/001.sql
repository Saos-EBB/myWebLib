-- Mitgliederverwaltung (A4). Keine Spalte `mandant`: Trennung pro Instanz. Beträge sind ganze Cent.
CREATE TABLE mitgliedsart (
    id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text         NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 200),
    beitrag_cent integer     NOT NULL CHECK (beitrag_cent >= 0),
    steuersatz  numeric(5,2) NOT NULL CHECK (steuersatz BETWEEN 0 AND 100)
);

CREATE TABLE mitglied (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Nutzer-ID aus dem Kernel, kein Fremdschlüssel über Schemas; höchstens ein Mitglied je Nutzer
    user_id        uuid        UNIQUE,
    vorname        text        NOT NULL CHECK (length(vorname) BETWEEN 1 AND 200),
    nachname       text        NOT NULL CHECK (length(nachname) BETWEEN 1 AND 200),
    email          text        CHECK (email IS NULL OR length(email) BETWEEN 3 AND 320),
    adresse        text        NOT NULL CHECK (length(adresse) <= 500),
    mitgliedsart_id uuid       NOT NULL REFERENCES mitgliedsart (id),
    eintritt_am    date        NOT NULL,
    austritt_am    date,
    erstellt       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mitglied_austritt ON mitglied (austritt_am) WHERE austritt_am IS NOT NULL;

CREATE TABLE beitrag (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    mitglied_id     uuid        NOT NULL REFERENCES mitglied (id) ON DELETE CASCADE,
    jahr            integer     NOT NULL CHECK (jahr BETWEEN 1900 AND 2200),
    betrag_cent     integer     NOT NULL CHECK (betrag_cent >= 0),
    -- Rechnung im Modul `rechnungen` (Port offen_anlegen), kein Fremdschlüssel über Schemas
    rechnung_id     text        NOT NULL,
    rechnung_nummer text        NOT NULL,
    faellig         date        NOT NULL,
    bezahlt_cent    integer     NOT NULL DEFAULT 0 CHECK (bezahlt_cent >= 0),
    status          text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen','bezahlt')),
    mahnstufe       integer     NOT NULL DEFAULT 0 CHECK (mahnstufe >= 0),
    gemahnt_am      timestamptz,
    UNIQUE (mitglied_id, jahr)
);
CREATE INDEX beitrag_offen ON beitrag (faellig) WHERE status = 'offen';
CREATE INDEX beitrag_nummer ON beitrag (upper(rechnung_nummer));

CREATE TABLE zahlung (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- null = ohne Zuordnung; Löschen des Beitrags (Mitglied weg) nimmt die Zahlung mit
    beitrag_id       uuid        REFERENCES beitrag (id) ON DELETE CASCADE,
    datum            date        NOT NULL,
    betrag_cent      integer     NOT NULL CHECK (betrag_cent > 0),
    verwendungszweck text        NOT NULL,
    auftraggeber     text        NOT NULL DEFAULT '',
    -- SHA-256 über Datum, Betrag, Verwendungszweck, Auftraggeber und die laufende Nummer gleicher Zeilen in der Datei
    schluessel       text        NOT NULL UNIQUE,
    importiert       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX zahlung_beitrag ON zahlung (beitrag_id);
CREATE INDEX zahlung_offen ON zahlung (datum DESC) WHERE beitrag_id IS NULL;

CREATE TABLE einwilligung (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    mitglied_id   uuid        NOT NULL REFERENCES mitglied (id) ON DELETE CASCADE,
    typ           text        NOT NULL CHECK (length(typ) BETWEEN 1 AND 100),
    erteilt_am    timestamptz NOT NULL DEFAULT now(),
    widerrufen_am timestamptz
);
CREATE INDEX einwilligung_mitglied ON einwilligung (mitglied_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON mitgliedsart, mitglied, beitrag, zahlung, einwilligung TO mitglieder;
