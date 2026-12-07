-- Support-Tickets zwischen Nutzer und Betreiber (Handoff module/support, Schritt 1)
-- user_id ist die Konto-ID ohne Fremdschlüssel (Schema konto ist fremd); NULL = Gast (z. B. gesperrt, kann sich nicht anmelden).
CREATE TABLE tickets (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid,
    -- Antwortadresse: das Modul kennt die Konto-Adresse nicht, darum gibt sie die Person an.
    email       text        NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
    kategorie   text        NOT NULL CHECK (kategorie ~ '^[a-z][a-z0-9_]{0,29}$'),
    betreff     text        NOT NULL CHECK (length(betreff) BETWEEN 1 AND 200),
    status      text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'beantwortet', 'geschlossen')),
    erstellt    timestamptz NOT NULL DEFAULT now(),
    geaendert   timestamptz NOT NULL DEFAULT now(),
    geschlossen timestamptz,
    CHECK ((status = 'geschlossen') = (geschlossen IS NOT NULL))
);
CREATE INDEX tickets_user ON tickets (user_id, erstellt DESC);
CREATE INDEX tickets_status ON tickets (status, geaendert DESC);

-- Erste Nachricht und alle Antworten. vom_team = Antwort vom Betreiber.
CREATE TABLE nachrichten (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id uuid        NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
    von       uuid,
    vom_team  boolean     NOT NULL,
    text      text        NOT NULL CHECK (length(text) BETWEEN 1 AND 5000),
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX nachrichten_ticket ON nachrichten (ticket_id, erstellt);

GRANT SELECT, INSERT, UPDATE, DELETE ON tickets, nachrichten TO support;
