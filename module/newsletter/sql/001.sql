-- Abonnenten mit Double Opt-in (Handoff module/newsletter.md, Schritt 1)
-- Abmelden löscht die Zeile sofort. bestaetigen_hash = SHA-256 des Tokens aus der Mail (nur bis zur Bestätigung).
-- abmelde_token steht im Klartext, weil jede Ausgabe ihn in den Link schreibt; er kann nur abmelden.
CREATE TABLE abonnenten (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    email            text        NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 320),
    status           text        NOT NULL DEFAULT 'wartet' CHECK (status IN ('wartet', 'bestaetigt')),
    bestaetigen_hash bytea       UNIQUE CHECK (length(bestaetigen_hash) = 32),
    angefragt        timestamptz NOT NULL DEFAULT now(),
    bestaetigt_am    timestamptz,
    abmelde_token    text        NOT NULL UNIQUE CHECK (abmelde_token ~ '^[0-9a-f]{64}$'),
    nutzer_id        uuid,
    CHECK ((status = 'bestaetigt') = (bestaetigt_am IS NOT NULL))
);
CREATE INDEX abonnenten_nutzer ON abonnenten (nutzer_id) WHERE nutzer_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON abonnenten TO newsletter;
