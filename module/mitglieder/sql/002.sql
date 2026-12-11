-- SEPA-Lastschrift (A4s). Beträge ganze Cent. Der Einzug ändert nie den Beitrag: bezahlt wird er über den Zahlungsabgleich.
CREATE TABLE mandat (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    mitglied_id      uuid        NOT NULL REFERENCES mitglied (id) ON DELETE CASCADE,
    mandats_id       text        NOT NULL UNIQUE CHECK (length(mandats_id) BETWEEN 1 AND 35),
    kontoinhaber     text        NOT NULL CHECK (length(kontoinhaber) BETWEEN 1 AND 200),
    iban             text        NOT NULL CHECK (length(iban) BETWEEN 15 AND 34),
    bic              text        CHECK (bic IS NULL OR length(bic) IN (8, 11)),
    unterschrieben_am date       NOT NULL,
    einmalig         boolean     NOT NULL DEFAULT false,
    widerrufen_am    date,
    erstellt         timestamptz NOT NULL DEFAULT now()
);
-- höchstens ein aktives Mandat je Mitglied
CREATE UNIQUE INDEX mandat_aktiv ON mandat (mitglied_id) WHERE widerrufen_am IS NULL;

CREATE TABLE lastschrift_lauf (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    msg_id     text        NOT NULL UNIQUE,
    einzug_am  date        NOT NULL,
    anzahl     integer     NOT NULL CHECK (anzahl > 0),
    summe_cent bigint      NOT NULL CHECK (summe_cent > 0),
    xml        text        NOT NULL,
    erstellt   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE lastschrift_posten (
    lauf_id        uuid    NOT NULL REFERENCES lastschrift_lauf (id) ON DELETE CASCADE,
    -- ein Beitrag wird nie zweimal eingezogen
    beitrag_id     uuid    NOT NULL UNIQUE REFERENCES beitrag (id) ON DELETE CASCADE,
    mandat_id      uuid    NOT NULL REFERENCES mandat (id) ON DELETE CASCADE,
    betrag_cent    integer NOT NULL CHECK (betrag_cent > 0),
    sequenz        text    NOT NULL CHECK (sequenz IN ('FRST','RCUR','OOFF','FNAL')),
    end_to_end_id  text    NOT NULL CHECK (length(end_to_end_id) BETWEEN 1 AND 35)
);
CREATE INDEX lastschrift_posten_lauf ON lastschrift_posten (lauf_id);
CREATE INDEX lastschrift_posten_mandat ON lastschrift_posten (mandat_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON mandat, lastschrift_lauf, lastschrift_posten TO mitglieder;
