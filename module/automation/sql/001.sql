-- automation: Regeln, Prompt-Versionen, Läufe (ohne Klartext), Labels aus menschlichen Korrekturen (Handoff module/automation)

-- Erst-Treffer-Regeln (Regex), Reihenfolge = prio. Kategorie steht in der Config, kein Fremdschlüssel.
CREATE TABLE regeln (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    muster     text        NOT NULL CHECK (length(muster) BETWEEN 1 AND 200),
    -- true: Groß-/Kleinschreibung zählt
    gross_klein boolean    NOT NULL DEFAULT false,
    kategorie  text        NOT NULL CHECK (kategorie ~ '^[a-z][a-z0-9_]*$'),
    prio       integer     NOT NULL,
    aktiv      boolean     NOT NULL DEFAULT true,
    erstellt   timestamptz NOT NULL DEFAULT now()
);

-- Anweisung vor dem Text beim Einstufen. Höchstens eine aktive, höchstens ein offener Kandidat.
CREATE TABLE prompt_versionen (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    kontext     text        NOT NULL CHECK (length(kontext) BETWEEN 1 AND 4000),
    status      text        NOT NULL CHECK (status IN ('kandidat', 'aktiv', 'abgeloest', 'abgelehnt')),
    treffer     integer     CHECK (treffer >= 0),
    geprueft    integer     CHECK (geprueft >= 0),
    geprueft_am timestamptz,
    erstellt    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX prompt_versionen_eine_aktiv ON prompt_versionen ((true)) WHERE status = 'aktiv';
CREATE UNIQUE INDEX prompt_versionen_ein_kandidat ON prompt_versionen ((true)) WHERE status = 'kandidat';

-- Kein Klartext: nur Referenz der Quelle und SHA-256 des Textes (Hex).
CREATE TABLE laeufe (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    quelle      text        NOT NULL CHECK (quelle ~ '^[a-z][a-z0-9-]{1,30}$'),
    ref         text        NOT NULL CHECK (length(ref) BETWEEN 1 AND 200),
    text_sha256 text        NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
    kategorie   text        CHECK (kategorie ~ '^[a-z][a-z0-9_]*$'),
    verfahren   text        NOT NULL CHECK (verfahren IN ('regel', 'modell', 'fehler')),
    regel_id    uuid,
    prompt_id   uuid,
    korrigiert  boolean     NOT NULL DEFAULT false,
    erstellt    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (quelle, ref),
    CHECK ((verfahren = 'fehler') = (kategorie IS NULL))
);
CREATE INDEX laeufe_erstellt ON laeufe (erstellt DESC, id);

-- Entsteht nur aus einer menschlichen Korrektur. Enthält den Text des Falls (Personenbezug möglich, keine Nutzer-ID).
CREATE TABLE labels (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    lauf_id   uuid        REFERENCES laeufe (id) ON DELETE SET NULL,
    text      text        NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    kategorie text        NOT NULL CHECK (kategorie ~ '^[a-z][a-z0-9_]*$'),
    -- Fest nach ID (siehe Modul): Prüfset wird nie Beispiel und umgekehrt.
    satz      text        NOT NULL CHECK (satz IN ('beispiel', 'pruefung')),
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX labels_ein_label_je_lauf ON labels (lauf_id) WHERE lauf_id IS NOT NULL;
CREATE INDEX labels_satz ON labels (satz, erstellt DESC);

CREATE FUNCTION satz_fest() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.satz IS DISTINCT FROM OLD.satz THEN
        RAISE EXCEPTION 'labels.satz ist nach dem Einfügen fest';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER labels_satz_fest BEFORE UPDATE ON labels FOR EACH ROW EXECUTE FUNCTION satz_fest();

GRANT SELECT, INSERT, UPDATE, DELETE ON regeln, prompt_versionen, laeufe, labels TO automation;
