-- Bestellung: Bestellungen, Positionen (Snapshot), Rabattcodes, Erstattungen, Statusautomat (Handoff module/bestellung)
-- Herkunft: Zuschnitt aus skeletons/s3-shop (shop-checkout, shop-discount, shop-orders) und s2-product (shop.service), Preise in Cent.
-- Keine Fremdschlüssel in andere Schemas: Produkt, Nutzer und Zahlung stehen als Snapshot bzw. nackte ID da.

-- Erlaubte Statuswechsel. Der Trigger unten erzwingt sie auch für direkte UPDATEs; der Code zusätzlich per bedingtem UPDATE.
CREATE TABLE uebergaenge (
    von  text NOT NULL,
    nach text NOT NULL,
    PRIMARY KEY (von, nach)
);
INSERT INTO uebergaenge (von, nach) VALUES
    ('offen', 'bezahlt'), ('offen', 'verfallen'), ('verfallen', 'bezahlt'),
    ('bezahlt', 'versendet'), ('bezahlt', 'erstattet'), ('versendet', 'erstattet');

CREATE TABLE rabattcodes (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    code             text        NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
    prozent          integer     CHECK (prozent BETWEEN 1 AND 100),
    betrag_cent      integer     CHECK (betrag_cent > 0),
    mindestwert_cent integer     NOT NULL DEFAULT 0 CHECK (mindestwert_cent >= 0),
    max_nutzungen    integer     CHECK (max_nutzungen > 0),
    gueltig_bis      timestamptz,
    aktiv            boolean     NOT NULL DEFAULT true,
    erstellt         timestamptz NOT NULL DEFAULT now(),
    geaendert        timestamptz NOT NULL DEFAULT now(),
    CHECK ((prozent IS NULL) <> (betrag_cent IS NULL))
);

CREATE TABLE bestellungen (
    id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Nutzer-ID aus dem Kernel bei angemeldetem Checkout, kein Fremdschlüssel
    nutzer_id        uuid,
    status           text         NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'bezahlt', 'versendet', 'verfallen', 'erstattet')),
    waehrung         char(3)      NOT NULL CHECK (waehrung ~ '^[A-Z]{3}$'),
    warenwert_cent   integer      NOT NULL CHECK (warenwert_cent >= 0),
    rabatt_cent      integer      NOT NULL DEFAULT 0 CHECK (rabatt_cent >= 0),
    rabattcode_id    uuid         REFERENCES rabattcodes (id),
    -- Snapshot des Codes, falls er später geändert wird
    rabatt_code      text,
    versandart       text         NOT NULL,
    versandart_name  text         NOT NULL,
    versand_cent     integer      NOT NULL CHECK (versand_cent >= 0),
    versand_steuersatz numeric(5,2) NOT NULL CHECK (versand_steuersatz BETWEEN 0 AND 100),
    gesamt_cent      integer      NOT NULL CHECK (gesamt_cent > 0),
    erstattet_cent   integer      NOT NULL DEFAULT 0 CHECK (erstattet_cent >= 0 AND erstattet_cent <= gesamt_cent),
    -- Kontaktfelder: NULL nur nach `loeschen` (unbezahlte Bestellung)
    name             varchar(200),
    email            varchar(254),
    telefon          varchar(40),
    lieferadresse    varchar(500),
    rechnungsadresse varchar(500),
    notiz            varchar(500),
    sendungsnummer   varchar(100),
    zahlung_id       uuid,
    zahlung_url      text,
    idem_schluessel  varchar(100) NOT NULL UNIQUE,
    idem_hash        char(64)     NOT NULL,
    erstellt         timestamptz  NOT NULL DEFAULT now(),
    geaendert        timestamptz  NOT NULL DEFAULT now(),
    bezahlt_am       timestamptz,
    versendet_am     timestamptz,
    nachgefasst_am   timestamptz,
    gesperrt_am      timestamptz,
    CHECK (gesamt_cent = warenwert_cent - rabatt_cent + versand_cent),
    CHECK ((rabattcode_id IS NULL) = (rabatt_code IS NULL))
);
CREATE INDEX bestellungen_status ON bestellungen (status, erstellt);
CREATE INDEX bestellungen_neu ON bestellungen (erstellt DESC, id DESC);
CREATE INDEX bestellungen_nutzer ON bestellungen (nutzer_id) WHERE nutzer_id IS NOT NULL;
CREATE INDEX bestellungen_rabatt ON bestellungen (rabattcode_id) WHERE rabattcode_id IS NOT NULL;
CREATE INDEX bestellungen_email ON bestellungen (lower(email));

-- Wechsel ohne Zeile in uebergaenge werfen, auch bei direktem UPDATE.
CREATE FUNCTION pruefe_uebergang() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT EXISTS (SELECT 1 FROM bestellung.uebergaenge WHERE von = OLD.status AND nach = NEW.status) THEN
        RAISE EXCEPTION 'Statuswechsel % -> % ist nicht erlaubt', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER bestellungen_uebergang BEFORE UPDATE OF status ON bestellungen
    FOR EACH ROW EXECUTE FUNCTION pruefe_uebergang();

-- Snapshot statt Fremdschlüssel: Name, Preis und Steuer, wie sie beim Kauf galten.
CREATE TABLE positionen (
    id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    bestellung_id    uuid         NOT NULL REFERENCES bestellungen (id),
    position         integer      NOT NULL CHECK (position >= 1),
    produkt_id       uuid         NOT NULL,
    varianten_id     uuid,
    sku              varchar(40)  NOT NULL,
    titel            varchar(120) NOT NULL,
    varianten_label  varchar(60),
    menge            integer      NOT NULL CHECK (menge BETWEEN 1 AND 99),
    einzelpreis_cent integer      NOT NULL CHECK (einzelpreis_cent > 0),
    steuersatz       numeric(5,2) NOT NULL CHECK (steuersatz BETWEEN 0 AND 100),
    -- Anteil dieser Position am Rabatt (Summe aller Positionen = bestellungen.rabatt_cent)
    rabatt_cent      integer      NOT NULL DEFAULT 0 CHECK (rabatt_cent >= 0 AND rabatt_cent <= einzelpreis_cent * menge),
    UNIQUE (bestellung_id, position)
);

-- Jede Erstattung zählt einmal (Idempotenz für zahlung.erstattet)
CREATE TABLE erstattungen (
    erstattung_id uuid        PRIMARY KEY,
    bestellung_id uuid        NOT NULL REFERENCES bestellungen (id),
    betrag_cent   integer     NOT NULL CHECK (betrag_cent > 0),
    zeit          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX erstattungen_bestellung ON erstattungen (bestellung_id);

-- Kein DELETE: Bestellungen sind Belege.
GRANT SELECT, INSERT, UPDATE ON bestellungen, rabattcodes TO bestellung;
GRANT SELECT, INSERT ON positionen, erstattungen TO bestellung;
GRANT SELECT ON uebergaenge TO bestellung;
