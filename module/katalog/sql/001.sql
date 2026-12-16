-- Katalog: Produkte, Varianten, Bilder (Handoff module/katalog, Schritt 1)
-- Herkunft: Zuschnitt aus skeletons/s3-shop (Migrationen 007/009/010/011/013/014), Preise in Cent, Bestand NULL = unbegrenzt.
-- pg_trgm ist eine „trusted“ Erweiterung: der Eigentümer der DB (mylib_migrator) darf sie anlegen, kein Superuser nötig.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA katalog;

CREATE TABLE produkte (
    id           uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    slug         text         NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
    sku          varchar(40)  NOT NULL UNIQUE CHECK (length(btrim(sku)) >= 1),
    titel        varchar(120) NOT NULL CHECK (length(btrim(titel)) >= 2),
    beschreibung text         NOT NULL DEFAULT '',
    kategorie    varchar(40)  NOT NULL CHECK (length(btrim(kategorie)) >= 1),
    preis_cent   integer      NOT NULL CHECK (preis_cent > 0),
    -- Erlaubte Sätze stehen in der Config des Mandanten und werden im Code geprüft, nicht per CHECK.
    steuersatz   numeric(5,2) NOT NULL CHECK (steuersatz BETWEEN 0 AND 100),
    -- NULL = unbegrenzt / auf Bestellung
    bestand      integer      CHECK (bestand IS NULL OR bestand >= 0),
    aktiv        boolean      NOT NULL DEFAULT true,
    erstellt     timestamptz  NOT NULL DEFAULT now(),
    geaendert    timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX produkte_neu       ON produkte (erstellt DESC, id DESC) WHERE aktiv;
CREATE INDEX produkte_preis     ON produkte (preis_cent, id) WHERE aktiv;
CREATE INDEX produkte_kategorie ON produkte (kategorie) WHERE aktiv;
CREATE INDEX produkte_titel_trgm ON produkte USING gin (titel gin_trgm_ops);

CREATE TABLE varianten (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    produkt_id   uuid        NOT NULL REFERENCES produkte (id) ON DELETE CASCADE,
    sku          varchar(40) UNIQUE,
    label        varchar(60) NOT NULL CHECK (length(btrim(label)) >= 1),
    aufpreis_cent integer    NOT NULL DEFAULT 0,
    bestand      integer     CHECK (bestand IS NULL OR bestand >= 0),
    position     integer     NOT NULL DEFAULT 0,
    aktiv        boolean     NOT NULL DEFAULT true,
    UNIQUE (produkt_id, label)
);
CREATE INDEX varianten_produkt ON varianten (produkt_id, position);

-- Snapshot aus medien.hochgeladen: nur ID, Besitzer und Variantennamen, kein Fremdschlüssel (anderes Schema).
CREATE TABLE medien (
    id        uuid   PRIMARY KEY,
    besitzer  uuid   NOT NULL,
    varianten text[] NOT NULL
);
CREATE INDEX medien_besitzer ON medien (besitzer);

-- medien_id ohne Fremdschlüssel: beim Zuordnen kann das Medium noch unbekannt sein (Varianten-Job läuft).
-- Dann steht in wartet_fuer die Konto-ID, die es zugeordnet hat; kommt medien.hochgeladen mit diesem Besitzer, wird sie
-- NULL (= sichtbar), bei anderem Besitzer entfällt die Zeile. Sichtbar ist nur, was wartet_fuer IS NULL hat.
CREATE TABLE produktbilder (
    produkt_id  uuid    NOT NULL REFERENCES produkte (id) ON DELETE CASCADE,
    medien_id   uuid    NOT NULL,
    wartet_fuer uuid,
    position    integer NOT NULL,
    PRIMARY KEY (produkt_id, medien_id)
);
CREATE INDEX produktbilder_wartet ON produktbilder (wartet_fuer) WHERE wartet_fuer IS NOT NULL;
CREATE INDEX produktbilder_medien ON produktbilder (medien_id);

-- Idempotenz für bestellung.aufgegeben: eine Bestellung bucht den Bestand genau einmal.
CREATE TABLE bestand_buchungen (
    bestellung_id uuid        PRIMARY KEY,
    zeit          timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON produkte, varianten, medien, produktbilder TO katalog;
GRANT SELECT, INSERT ON bestand_buchungen TO katalog;
