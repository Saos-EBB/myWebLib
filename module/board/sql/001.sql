-- Schwarzes Brett: Beiträge und Antworten (Handoff module/board, Schritt 1)
-- user_id ist die Konto-ID ohne Fremdschlüssel: das Konto liegt im Schema konto. Gelöscht wird über konto.geloescht.
CREATE TABLE beitraege (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid        NOT NULL,
    kategorie    text        NOT NULL CHECK (kategorie ~ '^[a-z][a-z0-9_]{0,29}$'),
    titel        text        NOT NULL CHECK (length(titel) BETWEEN 3 AND 80),
    text         text        NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
    strasse      text        CHECK (length(strasse) <= 80),
    sichtbarkeit text        NOT NULL CHECK (sichtbarkeit IN ('angemeldet', 'oeffentlich')),
    laeuft_ab    timestamptz NOT NULL,
    erstellt     timestamptz NOT NULL DEFAULT now()
);
-- Keyset-Paginierung der Liste
CREATE INDEX beitraege_erstellt ON beitraege (erstellt DESC, id DESC);
CREATE INDEX beitraege_user ON beitraege (user_id, erstellt DESC);

CREATE TABLE antworten (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    beitrag_id uuid        NOT NULL REFERENCES beitraege (id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL,
    text       text        NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
    erstellt   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX antworten_beitrag ON antworten (beitrag_id, erstellt, id);
CREATE INDEX antworten_user ON antworten (user_id, erstellt DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON beitraege, antworten TO board;
