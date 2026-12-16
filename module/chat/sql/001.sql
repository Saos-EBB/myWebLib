-- Direkt- und Gruppennachrichten (Handoff module/chat, Schritt 1 und 2)
-- user_id und absender_id sind Konto-IDs ohne Fremdschlüssel (das Schema konto ist fremd); Aufräumen über konto.geloescht.
-- Die Tabellen personen, sperren und bilder sind Snapshots aus Events anderer Module (profil, moderation, medien).
CREATE TABLE unterhaltungen (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    art              text        NOT NULL CHECK (art IN ('direkt', 'gruppe')),
    titel            text        CHECK (titel IS NULL OR (art = 'gruppe' AND length(titel) BETWEEN 1 AND 100)),
    -- kleinere und größere Konto-ID, mit ':' verbunden: höchstens eine Direktunterhaltung je Paar
    direkt_schluessel text       UNIQUE CHECK ((art = 'direkt') = (direkt_schluessel IS NOT NULL)),
    erstellt_von     uuid        NOT NULL,
    erstellt         timestamptz NOT NULL DEFAULT now(),
    letzte_nachricht timestamptz
);

CREATE TABLE teilnehmer (
    unterhaltung_id uuid        NOT NULL REFERENCES unterhaltungen (id) ON DELETE CASCADE,
    user_id         uuid        NOT NULL,
    beigetreten     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (unterhaltung_id, user_id)
);
CREATE INDEX teilnehmer_user ON teilnehmer (user_id);

CREATE TABLE nachrichten (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    unterhaltung_id uuid        NOT NULL REFERENCES unterhaltungen (id) ON DELETE CASCADE,
    absender_id     uuid        NOT NULL,
    inhalt          text        CHECK (length(inhalt) BETWEEN 1 AND 10000),
    medien_id       uuid,
    gesendet        timestamptz NOT NULL DEFAULT clock_timestamp(),
    -- gelöscht: inhalt und medien_id sind dann leer, die Zeile bleibt für die Reihenfolge und als Hinweis „gelöscht“
    geloescht       timestamptz,
    gemeldet        boolean     NOT NULL DEFAULT false,
    CHECK (geloescht IS NOT NULL OR inhalt IS NOT NULL OR medien_id IS NOT NULL)
);
-- Keyset-Seiten je Unterhaltung: neueste zuerst, id als Tie-Break
CREATE INDEX nachrichten_seite ON nachrichten (unterhaltung_id, gesendet DESC, id DESC);
CREATE INDEX nachrichten_absender ON nachrichten (absender_id, gesendet DESC);

-- Spiegel aus moderation.gesperrt/entsperrt; aktiv, wenn bis NULL oder in der Zukunft ist
CREATE TABLE sperren (
    user_id uuid PRIMARY KEY,
    bis     timestamptz
);

-- Snapshot aus profil.geaendert: Name und Bild zum Anzeigen, Sichtbarkeit zum Anlegen von Unterhaltungen
CREATE TABLE personen (
    user_id        uuid PRIMARY KEY,
    anzeigename    text NOT NULL,
    bild_medien_id uuid,
    sichtbarkeit   text NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet', 'privat'))
);

-- Snapshot aus medien.hochgeladen: wem ein Bild gehört und welche Varianten es gibt
CREATE TABLE bilder (
    id        uuid   PRIMARY KEY,
    besitzer  uuid   NOT NULL,
    varianten text[] NOT NULL
);
CREATE INDEX bilder_besitzer ON bilder (besitzer);

GRANT SELECT, INSERT, UPDATE, DELETE ON unterhaltungen, teilnehmer, nachrichten, sperren, personen, bilder TO chat;
