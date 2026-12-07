-- Guthaben als Ledger (guthaben Schritt 1). Echtes Geld: Buchungen sind unveränderlich, der Stand nie negativ.
-- Quelle: Reusable `guthaben-ledger-idempotent`, `append-only-tabelle-per-trigger`.

-- Jede Bewegung eine Zeile. Gleiche Referenz = eine Buchung (Events und Klicks kommen mehrfach).
CREATE TABLE buchungen (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id   uuid        NOT NULL,
    -- in Einheiten (z. B. Coins), positiv = gutgeschrieben, negativ = abgebucht
    betrag    bigint      NOT NULL CHECK (betrag <> 0),
    art       text        NOT NULL CHECK (art IN ('gutschrift', 'abbuchung', 'kauf', 'korrektur')),
    referenz  text        NOT NULL UNIQUE CHECK (length(referenz) BETWEEN 1 AND 200),
    grund     text,
    -- Stand nach dieser Buchung (Nachweis)
    stand     bigint      NOT NULL CHECK (stand >= 0),
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX buchungen_user ON buchungen (user_id, erstellt DESC);

-- Aktueller Stand je Person. Die Zeilensperre beim Update reiht parallele Buchungen derselben Person ein,
-- der CHECK verhindert einen negativen Stand.
CREATE TABLE konten (
    user_id uuid   PRIMARY KEY,
    stand   bigint NOT NULL CHECK (stand >= 0)
);

-- Art. 17 bei gesetzlicher Aufbewahrung: nichts löschen, nur sperren.
CREATE TABLE sperren (
    user_id uuid        PRIMARY KEY,
    zeit    timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION unveraenderlich() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'guthaben.%: % ist nicht erlaubt (unveränderlich)', TG_TABLE_NAME, TG_OP;
END $$;
CREATE TRIGGER buchungen_unveraenderlich BEFORE UPDATE OR DELETE ON buchungen FOR EACH ROW EXECUTE FUNCTION unveraenderlich();
CREATE TRIGGER buchungen_kein_truncate BEFORE TRUNCATE ON buchungen FOR EACH STATEMENT EXECUTE FUNCTION unveraenderlich();
CREATE TRIGGER konten_kein_delete BEFORE DELETE ON konten FOR EACH ROW EXECUTE FUNCTION unveraenderlich();
CREATE TRIGGER konten_kein_truncate BEFORE TRUNCATE ON konten FOR EACH STATEMENT EXECUTE FUNCTION unveraenderlich();

GRANT SELECT, INSERT ON buchungen, sperren TO guthaben;
GRANT SELECT, INSERT, UPDATE ON konten TO guthaben;
