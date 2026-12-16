-- Bestellung: Pfand und Lieferland (U-s2, allgemein).
-- Pfand je Stück steht als Snapshot an der Position, die Summe an der Bestellung. Gesamt = Warenwert − Rabatt + Pfand + Versand
-- (Rabatt nie auf Pfand, wie beim Versand). Alte Zeilen haben Pfand 0. pfand_steuersatz: Snapshot der Config zum Kaufzeitpunkt.
ALTER TABLE bestellungen
    ADD COLUMN pfand_cent        integer      NOT NULL DEFAULT 0 CHECK (pfand_cent >= 0),
    ADD COLUMN pfand_steuersatz  numeric(5,2) CHECK (pfand_steuersatz BETWEEN 0 AND 100),
    ADD COLUMN land              char(2)      CHECK (land ~ '^[A-Z]{2}$');
ALTER TABLE positionen
    ADD COLUMN pfand_cent integer NOT NULL DEFAULT 0 CHECK (pfand_cent >= 0);

-- Die alte Summen-Regel (ohne Pfand) ersetzen. Ihr Name wurde nicht vergeben, darum nach der Definition suchen.
DO $$
DECLARE c record;
BEGIN
    FOR c IN
        SELECT con.conname FROM pg_constraint con
          JOIN pg_class rel ON rel.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = rel.relnamespace
         WHERE n.nspname = current_schema() AND rel.relname = 'bestellungen' AND con.contype = 'c'
           AND pg_get_constraintdef(con.oid) ~ 'gesamt_cent = .*versand_cent'
    LOOP
        EXECUTE format('ALTER TABLE bestellungen DROP CONSTRAINT %I', c.conname);
    END LOOP;
END
$$;
ALTER TABLE bestellungen
    ADD CONSTRAINT bestellungen_gesamt_mit_pfand CHECK (gesamt_cent = warenwert_cent - rabatt_cent + pfand_cent + versand_cent),
    ADD CONSTRAINT bestellungen_pfand_satz CHECK (pfand_cent = 0 OR pfand_steuersatz IS NOT NULL);
