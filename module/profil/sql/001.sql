-- Öffentliches Profil zum Konto (Handoff module/profil, Schritt 1)
-- user_id ist die Konto-ID ohne Fremdschlüssel: das Konto liegt im Schema konto, das Modul sieht es nicht.
-- Gelöscht wird über das Event konto.geloescht.
CREATE TABLE profile (
    user_id        uuid        PRIMARY KEY,
    anzeigename    text        NOT NULL CHECK (anzeigename = btrim(anzeigename) AND length(anzeigename) BETWEEN 1 AND 60),
    -- Bild kommt mit Schritt 2 über das Modul medien; nur die ID, kein Fremdschlüssel.
    bild_medien_id uuid,
    -- frei wählbare Felder (Über mich, Ort …), flach: Schlüssel → Text
    felder         jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(felder) = 'object'),
    sichtbarkeit   text        NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet', 'privat')),
    geaendert      timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON profile TO profil;
