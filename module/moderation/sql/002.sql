-- Sperren in der Community (Handoff module/moderation, Schritt 2)
-- Sperrt nicht das Konto (das gehört dem Kernel), sondern meldet per Event moderation.gesperrt an chat, matching usw.
CREATE TABLE sperren (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        uuid        NOT NULL,
    -- NULL = automatisch nach Meldungen
    von            uuid,
    grund          text        NOT NULL CHECK (length(grund) BETWEEN 1 AND 500),
    -- NULL = bis aufgehoben
    bis            timestamptz,
    erstellt       timestamptz NOT NULL DEFAULT now(),
    aufgehoben     timestamptz,
    aufgehoben_von uuid,
    CHECK (bis IS NULL OR bis > erstellt)
);
CREATE INDEX sperren_user ON sperren (user_id, erstellt DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON sperren TO moderation;
