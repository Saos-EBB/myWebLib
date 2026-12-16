-- Organisationen und Care (Handoff module/orgs). Quelle der Idee: s4-community core/care (organizations, org_members,
-- managed_accounts), neu geschnitten; kein Code übernommen.
-- user_id/betreuer_id/betreut_id sind Konto-IDs ohne Fremdschlüssel: das Konto liegt im Schema konto, das Modul sieht es nicht.
CREATE TABLE organisationen (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name         text        NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 2 AND 100),
    beschreibung text        CHECK (length(beschreibung) <= 2000),
    erstellt     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mitgliedschaften (
    org_id  uuid        NOT NULL REFERENCES organisationen (id) ON DELETE CASCADE,
    user_id uuid        NOT NULL,
    rolle   text        NOT NULL CHECK (rolle IN ('admin', 'mitglied')),
    seit    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, user_id)
);
CREATE INDEX mitgliedschaften_user ON mitgliedschaften (user_id);

CREATE TABLE betreuung (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    betreuer_id uuid        NOT NULL,
    betreut_id  uuid        NOT NULL,
    org_id      uuid        REFERENCES organisationen (id) ON DELETE SET NULL,
    angenommen  timestamptz,
    ablauf      timestamptz,
    erstellt    timestamptz NOT NULL DEFAULT now(),
    CHECK (betreuer_id <> betreut_id),
    UNIQUE (betreut_id, betreuer_id)
);
CREATE INDEX betreuung_betreuer ON betreuung (betreuer_id);
CREATE INDEX betreuung_org ON betreuung (org_id);

-- Namens-Snapshot aus dem Event profil.geaendert (profil hat keinen Port).
CREATE TABLE namen (
    user_id     uuid PRIMARY KEY,
    anzeigename text NOT NULL
);

GRANT SELECT, INSERT, UPDATE, DELETE ON organisationen, mitgliedschaften, betreuung, namen TO orgs;
