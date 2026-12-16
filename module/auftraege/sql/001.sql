-- auftraege: Team, Qualifikationen, Aufträge und Zuweisungen mit Grund (Handoff module/auftraege)
-- Bewusst nicht gespeichert: Abschlusszeitpunkt, Dauer, Bewertungen, Quoten (sonst ließe sich je Person ein Tempo ableiten).

-- Wer Aufträge bekommen kann. person_id = Konto-ID, ohne Fremdschlüssel (Snapshot statt Fremdschlüssel, Modulgrenze).
CREATE TABLE personen (
    person_id uuid        PRIMARY KEY,
    name      text        NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    aktiv     boolean     NOT NULL DEFAULT true,
    erstellt  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE qualifikationen (
    person_id     uuid NOT NULL REFERENCES personen (person_id) ON DELETE CASCADE,
    qualifikation text NOT NULL CHECK (qualifikation ~ '^[a-z][a-z0-9_-]{0,39}$'),
    PRIMARY KEY (person_id, qualifikation)
);

CREATE TABLE auftraege (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    titel        text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 200),
    beschreibung text        NOT NULL DEFAULT '' CHECK (length(beschreibung) <= 19000),
    von          timestamptz,
    bis          timestamptz,
    kategorie    text        CHECK (kategorie ~ '^[a-z][a-z0-9_]*$'),
    lauf         uuid,
    verfahren    text        CHECK (verfahren IN ('regel', 'modell', 'fehler', 'hand')),
    status       text        NOT NULL DEFAULT 'neu' CHECK (status IN ('neu', 'offen', 'zugewiesen', 'abgeschlossen')),
    erstellt     timestamptz NOT NULL DEFAULT now(),
    CHECK ((von IS NULL) = (bis IS NULL)),
    CHECK (von IS NULL OR (bis > von AND bis - von <= interval '62 days'))
);
CREATE INDEX auftraege_liste ON auftraege (erstellt DESC, id DESC);
CREATE INDEX auftraege_status ON auftraege (status);

-- Jede Zuweisung hat einen Grund (NOT NULL, nicht leer). person_id ohne Fremdschlüssel: loeschen() entfernt sie ausdrücklich.
CREATE TABLE zuweisungen (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    auftrag_id     uuid        NOT NULL REFERENCES auftraege (id) ON DELETE CASCADE,
    person_id      uuid        NOT NULL,
    regel          text        NOT NULL CHECK (regel IN ('qualifikation', 'verfuegbar', 'wenigste_offene', 'reihum', 'manuell')),
    grund          text        NOT NULL CHECK (length(btrim(grund)) BETWEEN 1 AND 2000),
    aktiv          boolean     NOT NULL DEFAULT true,
    rueckgabe_grund text       CHECK (rueckgabe_grund IS NULL OR length(btrim(rueckgabe_grund)) BETWEEN 1 AND 500),
    -- clock_timestamp: auch Zuweisungen in einer Transaktion hintereinander haben eine Reihenfolge (für „reihum“)
    erstellt       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX zuweisungen_eine_aktive ON zuweisungen (auftrag_id) WHERE aktiv;
CREATE INDEX zuweisungen_auftrag ON zuweisungen (auftrag_id);
CREATE INDEX zuweisungen_person ON zuweisungen (person_id, erstellt DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON personen, qualifikationen, auftraege, zuweisungen TO auftraege;
