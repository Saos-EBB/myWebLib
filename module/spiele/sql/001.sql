-- Spiele: Profil-Snapshot, Beef, Spielstand, Badges, Zähne, Ketten, Exil, Auszahlungen (N-spiele)
-- Quelle: skeletons/s4-community/backend/src/modules/hidden/{beef,badge,teeth} (Tabellen beefs, beef_votes, beef_comments, beef_games, badges, teeth).
-- Keine Fremdschlüssel auf andere Module (konto, profil): Personen sind nur IDs.

-- Anzeigename aus dem Event profil.geaendert (Snapshot statt Fremdschlüssel).
CREATE TABLE profile (
    user_id      uuid        PRIMARY KEY,
    anzeigename  text        NOT NULL CHECK (length(anzeigename) BETWEEN 1 AND 200),
    aktualisiert timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE beefs (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    initiator_id   uuid        NOT NULL,
    ziel_id        uuid        NOT NULL,
    tldr           text        NOT NULL CHECK (length(tldr) BETWEEN 1 AND 50),
    status         text        NOT NULL CHECK (status IN ('wartet_einsatz','freigabe','wartet','aktiv','spiel_bereit','im_spiel','beendet','gekniffen','abgelehnt')),
    sieger_id      uuid,
    dauer_sek      integer     NOT NULL CHECK (dauer_sek > 0),
    endet          timestamptz,
    -- Einsatz je Seite beim Anlegen (die Config kann sich später ändern); pot = Summe der gezahlten Einsätze
    einsatz        integer     NOT NULL DEFAULT 0 CHECK (einsatz >= 0),
    pot            integer     NOT NULL DEFAULT 0 CHECK (pot >= 0),
    initiator_zahlte boolean   NOT NULL DEFAULT false,
    ziel_zahlte    boolean     NOT NULL DEFAULT false,
    -- Annahme in Arbeit: Absicht ist gespeichert, die Abbuchung läuft (Absturzschutz, siehe Job einsatz_abgleich)
    annahme_laeuft boolean     NOT NULL DEFAULT false,
    spielart       text        NOT NULL CHECK (spielart IN ('rps','tictactoe','mastermind','reaction')),
    antwort_bis    timestamptz,
    spiel_frist    timestamptz,
    kommentar_bis  timestamptz,
    erstellt       timestamptz NOT NULL DEFAULT now(),
    geaendert      timestamptz NOT NULL DEFAULT now(),
    CHECK (initiator_id <> ziel_id)
);
-- Ein laufender Beef je Paar, egal wer anfängt (Quelle Migration 020).
CREATE UNIQUE INDEX beefs_ein_laufender_je_paar ON beefs (LEAST(initiator_id, ziel_id), GREATEST(initiator_id, ziel_id))
    WHERE status IN ('wartet_einsatz','freigabe','wartet','aktiv','spiel_bereit','im_spiel');
CREATE INDEX beefs_initiator ON beefs (initiator_id);
CREATE INDEX beefs_ziel ON beefs (ziel_id);
CREATE INDEX beefs_status ON beefs (status, endet);

CREATE TABLE beef_stimmen (
    beef_id    uuid        NOT NULL REFERENCES beefs (id) ON DELETE CASCADE,
    waehler_id uuid        NOT NULL,
    seite      text        NOT NULL CHECK (seite IN ('initiator','ziel')),
    einsatz    integer     NOT NULL CHECK (einsatz > 0),
    -- false = Absicht gespeichert, Abbuchung noch offen; gezählt wird nur gebucht
    gebucht    boolean     NOT NULL DEFAULT false,
    erstellt   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (beef_id, waehler_id)
);
CREATE INDEX beef_stimmen_waehler ON beef_stimmen (waehler_id);

CREATE TABLE beef_kommentare (
    id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    beef_id  uuid        NOT NULL REFERENCES beefs (id) ON DELETE CASCADE,
    user_id  uuid        NOT NULL,
    inhalt   text        NOT NULL CHECK (length(inhalt) BETWEEN 1 AND 500),
    erstellt timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX beef_kommentare_beef ON beef_kommentare (beef_id, erstellt);
CREATE INDEX beef_kommentare_user ON beef_kommentare (user_id);

CREATE TABLE beef_spiele (
    beef_id         uuid        PRIMARY KEY REFERENCES beefs (id) ON DELETE CASCADE,
    spielart        text        NOT NULL,
    state           jsonb       NOT NULL,
    zug_frist       timestamptz,
    initiator_bereit boolean    NOT NULL DEFAULT false,
    ziel_bereit     boolean     NOT NULL DEFAULT false,
    fertig          boolean     NOT NULL DEFAULT false,
    sieger_id       uuid,
    aktualisiert    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE badges (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id   uuid        NOT NULL,
    beef_id   uuid        NOT NULL REFERENCES beefs (id) ON DELETE CASCADE,
    art       text        NOT NULL CHECK (art IN ('sieger','verlierer','feigling')),
    laeuft_ab timestamptz NOT NULL,
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX badges_user ON badges (user_id, laeuft_ab);
CREATE INDEX badges_beef ON badges (beef_id);

CREATE TABLE zaehne (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    besitzer_id  uuid        NOT NULL,
    von_user_id  uuid        NOT NULL,
    beef_id      uuid        NOT NULL REFERENCES beefs (id) ON DELETE CASCADE,
    in_kette     boolean     NOT NULL DEFAULT false,
    erstellt     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX zaehne_besitzer ON zaehne (besitzer_id) WHERE NOT in_kette;
CREATE INDEX zaehne_von ON zaehne (von_user_id);
CREATE INDEX zaehne_beef ON zaehne (beef_id);

CREATE TABLE ketten (
    id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id  uuid        NOT NULL,
    erstellt timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ketten_user ON ketten (user_id);

CREATE TABLE exil (
    user_id uuid        PRIMARY KEY,
    bis     timestamptz NOT NULL
);

-- Gutschriften (Sieger, Wetter, Erstattung, Bonus): erst hier geplant (in der tx des Beefs), dann über den Port
-- guthaben.gutschreiben gebucht. Die Referenz ist der Schlüssel; der Job einsatz_abgleich holt Nachzügler nach.
CREATE TABLE auszahlungen (
    referenz  text        PRIMARY KEY CHECK (length(referenz) BETWEEN 1 AND 200),
    user_id   uuid        NOT NULL,
    betrag    integer     NOT NULL CHECK (betrag > 0),
    beef_id   uuid        NOT NULL,
    grund     text        NOT NULL,
    erledigt  timestamptz,
    fehler    text,
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auszahlungen_offen ON auszahlungen (erstellt) WHERE erledigt IS NULL;
CREATE INDEX auszahlungen_user ON auszahlungen (user_id);
CREATE INDEX auszahlungen_beef ON auszahlungen (beef_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON profile, beefs, beef_stimmen, beef_kommentare, beef_spiele, badges, zaehne, ketten, exil, auszahlungen TO spiele;
