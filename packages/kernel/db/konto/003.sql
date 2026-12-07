-- Zweiter Faktor: TOTP mit Backup-Codes und kurzlebige Anmelde-Tickets
-- Ein Gerät pro Nutzer. bestaetigt NULL = eingerichtet, aber noch kein gültiger Code gesehen: zählt nicht.
CREATE TABLE totp (
    nutzer_id       uuid        PRIMARY KEY REFERENCES nutzer (id) ON DELETE CASCADE,
    secret          text        NOT NULL,
    bestaetigt      timestamptz,
    -- Zeitschritt (Unixzeit / 30) des letzten angenommenen Codes: jeder Code gilt nur einmal
    letzter_schritt bigint,
    -- SHA-256 der Backup-Codes; ein benutzter wird entfernt
    backup_codes    text[]      NOT NULL DEFAULT '{}'
);

-- Passwort war richtig, der zweite Faktor fehlt noch. Im Cookie/Body steht der Token, hier sein SHA-256.
CREATE TABLE anmelde_tickets (
    token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
    nutzer_id  uuid        NOT NULL REFERENCES nutzer (id) ON DELETE CASCADE,
    ablauf     timestamptz NOT NULL,
    versuche   int         NOT NULL DEFAULT 0
);
CREATE INDEX anmelde_tickets_nutzer ON anmelde_tickets (nutzer_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON totp, anmelde_tickets TO konto;
