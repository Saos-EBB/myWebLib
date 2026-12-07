-- Rechnungen, lückenlose Nummern, unveränderlich (rechnungen Schritt 1)
-- RECHTLICH OFFEN (vor Verkauf prüfen): Pflichtangaben nach § 11 UStG, E-Rechnung.

-- Ein Zähler je Kreis und Jahr. Die Nummer wird in derselben tx wie die Rechnung gezogen:
-- rollt die tx zurück, rollt der Zähler mit zurück, es entsteht keine Lücke. Die Zeile sperrt parallele Rechnungen.
CREATE TABLE nummernkreise (
    kreis     text    NOT NULL CHECK (kreis IN ('rechnung', 'storno')),
    jahr      integer NOT NULL CHECK (jahr BETWEEN 2000 AND 2999),
    letzte    integer NOT NULL CHECK (letzte >= 0),
    PRIMARY KEY (kreis, jahr)
);

CREATE TABLE rechnungen (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    nummer        text        NOT NULL UNIQUE,
    art           text        NOT NULL CHECK (art IN ('rechnung', 'storno')),
    -- Storno: die stornierte Rechnung
    bezug_id      uuid        REFERENCES rechnungen (id),
    -- Kunde im Kernel (NULL bei Gast)
    user_id       uuid,
    -- Snapshot zum Zeitpunkt der Rechnung: { name, adresse, email }
    empfaenger    jsonb       NOT NULL,
    -- Snapshot: [{ bezeichnung, menge, einzelBruttoCent, steuersatz, bruttoCent, steuerCent }]
    positionen    jsonb       NOT NULL CHECK (jsonb_typeof(positionen) = 'array'),
    netto_cent    integer     NOT NULL,
    steuer_cent   integer     NOT NULL,
    brutto_cent   integer     NOT NULL CHECK (brutto_cent = netto_cent + steuer_cent),
    waehrung      char(3)     NOT NULL CHECK (waehrung ~ '^[A-Z]{3}$'),
    datum         date        NOT NULL,
    faellig       date        NOT NULL,
    -- Woher (z. B. bestellung + Bestell-ID): dieselbe Quelle ergibt höchstens eine Rechnung
    quelle        text        NOT NULL,
    quelle_id     text        NOT NULL,
    erstellt      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (quelle, quelle_id, art)
);
CREATE INDEX rechnungen_user ON rechnungen (user_id);
CREATE INDEX rechnungen_bezug ON rechnungen (bezug_id);

-- Art. 17 bei gesetzlicher Aufbewahrung: nicht löschen, nur sperren (eigene Tabelle, weil rechnungen unveränderlich ist).
CREATE TABLE sperren (
    rechnung_id uuid        PRIMARY KEY REFERENCES rechnungen (id),
    zeit        timestamptz NOT NULL DEFAULT now()
);

-- Unveränderlich: UPDATE, DELETE, TRUNCATE werfen, auch für den Eigentümer.
CREATE FUNCTION unveraenderlich() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'rechnungen.%: % ist nicht erlaubt (unveränderlich)', TG_TABLE_NAME, TG_OP;
END $$;
CREATE TRIGGER rechnungen_unveraenderlich BEFORE UPDATE OR DELETE ON rechnungen FOR EACH ROW EXECUTE FUNCTION unveraenderlich();
CREATE TRIGGER rechnungen_kein_truncate BEFORE TRUNCATE ON rechnungen FOR EACH STATEMENT EXECUTE FUNCTION unveraenderlich();
CREATE TRIGGER sperren_unveraenderlich BEFORE UPDATE OR DELETE ON sperren FOR EACH ROW EXECUTE FUNCTION unveraenderlich();
CREATE TRIGGER sperren_kein_truncate BEFORE TRUNCATE ON sperren FOR EACH STATEMENT EXECUTE FUNCTION unveraenderlich();

GRANT SELECT, INSERT, UPDATE ON nummernkreise TO rechnungen;
GRANT SELECT, INSERT ON rechnungen, sperren TO rechnungen;
