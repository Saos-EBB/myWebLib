-- Termine und Warteliste (A3)
-- btree_gist ist eine „trusted“ Erweiterung (wie pg_trgm in suche): der Eigentümer der DB legt sie an, kein Superuser nötig.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA termine;

-- Zeiten absolut in UTC (timestamptz); Europe/Vienna braucht nur die Anzeige (Mail) und die Öffnungszeiten.
CREATE TABLE termin (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- ID aus der Config (tenant.module.termine.ressourcen), kein Fremdschlüssel
    ressource_id  text        NOT NULL CHECK (ressource_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
    zeitraum      tstzrange   NOT NULL CHECK (NOT isempty(zeitraum) AND lower_inf(zeitraum) = false AND upper_inf(zeitraum) = false),
    status        text        NOT NULL CHECK (status IN ('gehalten','bestaetigt','storniert','abgelaufen','erschienen','nicht_erschienen')),
    -- nur bei `gehalten`: bis dahin gehört der Slot dem Wartelisten-Angebot
    gehalten_bis  timestamptz,
    name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    email         text        NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
    -- Nutzer-ID aus dem Kernel, wenn angemeldet gebucht wurde (für Export und Löschen), kein Fremdschlüssel
    nutzer_id     uuid,
    erstellt      timestamptz NOT NULL DEFAULT now(),
    -- Erinnerung geht genau einmal raus: gesetzt im selben UPDATE, das den Versand einreiht
    erinnert_am   timestamptz,
    -- Teilnahme über den Link in der Erinnerung bestätigt
    teilnahme_bestaetigt timestamptz,
    CHECK (status <> 'gehalten' OR gehalten_bis IS NOT NULL),
    -- Storno und Ablauf geben den Slot frei, dafür die WHERE-Bedingung (WITHOUT OVERLAPS ginge nicht). Kein now() darin:
    -- abgelaufene Haltezeiten setzt der Cron-Job `halten-ablauf` auf `abgelaufen`.
    EXCLUDE USING gist (ressource_id WITH =, zeitraum WITH &&) WHERE (status IN ('bestaetigt','gehalten'))
);
CREATE INDEX termin_zeit ON termin USING gist (ressource_id, zeitraum);
CREATE INDEX termin_gehalten ON termin (gehalten_bis) WHERE status = 'gehalten';
CREATE INDEX termin_erinnerung ON termin (lower(zeitraum)) WHERE status = 'bestaetigt' AND erinnert_am IS NULL;
CREATE INDEX termin_nutzer ON termin (nutzer_id) WHERE nutzer_id IS NOT NULL;

CREATE TABLE warteliste (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    ressource_id  text        NOT NULL CHECK (ressource_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
    -- Zeitfenster, in dem jeder Slot recht ist
    wunsch        tstzrange   NOT NULL CHECK (NOT isempty(wunsch) AND lower_inf(wunsch) = false AND upper_inf(wunsch) = false),
    name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    email         text        NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
    nutzer_id     uuid,
    erstellt      timestamptz NOT NULL DEFAULT now(),
    status        text        NOT NULL DEFAULT 'wartend' CHECK (status IN ('wartend','angeboten','angenommen','abgelaufen')),
    -- der gehaltene Termin, solange das Angebot offen ist
    angebot_termin_id uuid
);
CREATE INDEX warteliste_offen ON warteliste (ressource_id, erstellt) WHERE status = 'wartend';

-- Links in Mails: der Token ist 32 Zufallsbytes, in der DB nur sein SHA-256. Einmalig (benutzt_am), mit Ablauf.
CREATE TABLE token (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash   bytea       NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    zweck        text        NOT NULL CHECK (zweck IN ('storno','angebot','bestaetigen')),
    termin_id    uuid        NOT NULL REFERENCES termin (id) ON DELETE CASCADE,
    ablauf       timestamptz NOT NULL,
    benutzt_am   timestamptz,
    erstellt     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX token_termin ON token (termin_id);

-- No-Show-Zähler je E-Mail-Adresse (klein geschrieben)
CREATE TABLE no_show (
    email        text        PRIMARY KEY,
    anzahl       integer     NOT NULL DEFAULT 0 CHECK (anzahl >= 0),
    zuletzt      timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON termin, warteliste, token, no_show TO termine;
