-- Reklamation: Fälle zu Bestellungen, Verlauf, Foto-Snapshot, Statusautomat (Handoff module/reklamation)
-- Herkunft: Zuschnitt aus skeletons/s3-shop (shop-cases.service: eine offene Meldung je Bestellung, Gründe, Verlauf mit internen
-- Notizen; shop-refund.service: nur einmal erstatten). Statusautomat nach Reusable sql-guarded-statusuebergang.
-- Keine Fremdschlüssel in andere Schemas: Bestellung, Nutzer und Medien stehen als nackte ID da.

-- Erlaubte Statuswechsel. Der Trigger unten erzwingt sie auch für direkte UPDATEs; der Code zusätzlich per bedingtem UPDATE.
CREATE TABLE uebergaenge (
    von  text NOT NULL,
    nach text NOT NULL,
    PRIMARY KEY (von, nach)
);
INSERT INTO uebergaenge (von, nach) VALUES
    ('offen', 'erstattung_angefordert'), ('offen', 'abgeschlossen'),
    ('erstattung_angefordert', 'erstattet'), ('erstattung_angefordert', 'abgeschlossen'),
    ('erstattet', 'abgeschlossen');

CREATE TABLE faelle (
    id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    bestellung_id    uuid          NOT NULL,
    nutzer_id        uuid,
    status           text          NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'erstattung_angefordert', 'erstattet', 'abgeschlossen')),
    grund            text          NOT NULL CHECK (grund IN ('nicht_erhalten', 'falscher_artikel', 'beschaedigt', 'falsche_groesse', 'sonstiges')),
    -- Snapshot aus dem Port der Bestellung (geprüfter Kontakt), kein Formularfeld
    name             varchar(200),
    email            varchar(254),
    beschreibung     varchar(2000) NOT NULL CHECK (length(beschreibung) >= 10),
    fotos            uuid[]        NOT NULL DEFAULT '{}' CHECK (cardinality(fotos) <= 5),
    waehrung         char(3)       NOT NULL CHECK (waehrung ~ '^[A-Z]{3}$'),
    erstattung_cent  integer       CHECK (erstattung_cent > 0),
    erstattung_notiz varchar(500),
    erstattet_cent   integer       CHECK (erstattet_cent > 0),
    ergebnis         varchar(1000),
    erstellt         timestamptz   NOT NULL DEFAULT now(),
    geaendert        timestamptz   NOT NULL DEFAULT now(),
    angefordert_am   timestamptz,
    erstattet_am     timestamptz,
    abgeschlossen_am timestamptz,
    gesperrt_am      timestamptz,
    -- Erstattung nur einmal pro Fall: ein Fall mit angeforderter oder erfolgter Erstattung hat den Betrag (gesetzt nur aus `offen`).
    CHECK (status IN ('offen', 'abgeschlossen') OR erstattung_cent IS NOT NULL)
);
-- Eine offene Meldung je Bestellung
CREATE UNIQUE INDEX faelle_eine_offene ON faelle (bestellung_id) WHERE status IN ('offen', 'erstattung_angefordert');
CREATE INDEX faelle_liste ON faelle (status, erstellt DESC, id DESC);
CREATE INDEX faelle_neu ON faelle (erstellt DESC, id DESC);
CREATE INDEX faelle_bestellung ON faelle (bestellung_id);
CREATE INDEX faelle_nutzer ON faelle (nutzer_id) WHERE nutzer_id IS NOT NULL;

-- Wechsel ohne Zeile in uebergaenge werfen, auch bei direktem UPDATE.
CREATE FUNCTION pruefe_uebergang() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT EXISTS (SELECT 1 FROM reklamation.uebergaenge WHERE von = OLD.status AND nach = NEW.status) THEN
        RAISE EXCEPTION 'Statuswechsel % -> % ist nicht erlaubt', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER faelle_uebergang BEFORE UPDATE OF status ON faelle
    FOR EACH ROW EXECUTE FUNCTION pruefe_uebergang();

-- Verlauf. Die Beschreibung beim Anlegen steht in faelle.beschreibung, nicht doppelt.
CREATE TABLE nachrichten (
    id        uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    fall_id   uuid          NOT NULL REFERENCES faelle (id),
    von       text          NOT NULL CHECK (von IN ('kundin', 'team')),
    autor_id  uuid,
    text      varchar(2000) NOT NULL CHECK (length(text) >= 1),
    intern    boolean       NOT NULL DEFAULT false,
    erstellt  timestamptz   NOT NULL DEFAULT now(),
    -- interne Notizen gibt es nur vom Team
    CHECK (NOT intern OR von = 'team')
);
CREATE INDEX nachrichten_fall ON nachrichten (fall_id, erstellt, id);
CREATE INDEX nachrichten_autor ON nachrichten (autor_id) WHERE autor_id IS NOT NULL;

-- Kopie aus medien.hochgeladen: wem gehört das Foto, welche Varianten gibt es (kein Port in medien)
CREATE TABLE medien (
    id        uuid   PRIMARY KEY,
    besitzer  uuid   NOT NULL,
    varianten text[] NOT NULL
);
CREATE INDEX medien_besitzer ON medien (besitzer);

-- Kein DELETE auf Fällen und Nachrichten: sperren statt löschen.
GRANT SELECT, INSERT, UPDATE ON faelle, nachrichten TO reklamation;
GRANT SELECT, INSERT, DELETE ON medien TO reklamation;
GRANT SELECT ON uebergaenge TO reklamation;
