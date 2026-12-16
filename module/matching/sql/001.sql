-- Entdecken/Swipen, gegenseitige Treffer (Handoff module/matching, Schritt 1)
-- Alle user_id/ziel_id sind Konto-IDs ohne Fremdschlüssel: das Konto liegt im Schema konto, das Modul sieht es nicht.
-- Gelöscht wird über das Event konto.geloescht.

-- Snapshot aus profil.geaendert: wer kein Profil hat, kommt nicht ins Deck.
CREATE TABLE kandidaten (
    user_id        uuid        PRIMARY KEY,
    anzeigename    text        NOT NULL,
    bild_medien_id uuid,
    sichtbarkeit   text        NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet', 'privat')),
    geaendert      timestamptz NOT NULL DEFAULT now()
);

-- Eigener Ort für den Umkreis (nur mit Modul orte; dessen ID ist ganzzahlig, kein Fremdschlüssel).
CREATE TABLE standort (
    user_id uuid PRIMARY KEY,
    ort_id  bigint NOT NULL
);

CREATE TABLE swipes (
    user_id  uuid        NOT NULL,
    ziel_id  uuid        NOT NULL,
    aktion   text        NOT NULL CHECK (aktion IN ('like', 'skip')),
    zeit     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, ziel_id),
    CHECK (user_id <> ziel_id)
);
-- Gegen-Like prüfen und alle Zeilen zu einer Person löschen
CREATE INDEX swipes_ziel ON swipes (ziel_id, user_id);

-- Ein Treffer je Paar, user_a < user_b.
CREATE TABLE treffer (
    id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_a   uuid        NOT NULL,
    user_b   uuid        NOT NULL,
    erstellt timestamptz NOT NULL DEFAULT now(),
    CHECK (user_a < user_b),
    UNIQUE (user_a, user_b)
);
CREATE INDEX treffer_b ON treffer (user_b);

-- Kopie der Moderationssperre; gilt, solange bis NULL ist oder in der Zukunft liegt.
CREATE TABLE sperren (
    user_id uuid PRIMARY KEY,
    bis     timestamptz
);

GRANT SELECT, INSERT, UPDATE, DELETE ON kandidaten, standort, swipes, treffer, sperren TO matching;
