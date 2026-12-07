-- Abos (zahlung Schritt 3b)
CREATE TABLE abos (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- NULL nach Kontolöschung (pseudonymisiert, Zeile bleibt als Nachweis)
    user_id     uuid,
    plan        text        NOT NULL CHECK (plan ~ '^[a-z][a-z0-9-]{0,40}$'),
    anbieter    text        NOT NULL CHECK (anbieter IN ('fake', 'stripe')),
    -- offen = Checkout läuft; aktiv; ueberfaellig = Zahlung gescheitert, Stripe versucht weiter; beendet
    status      text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'aktiv', 'ueberfaellig', 'beendet')),
    -- Läuft zum Periodenende aus (gekündigt, aber noch bezahlt)
    kuendigt    boolean     NOT NULL DEFAULT false,
    aktiv_bis   timestamptz,
    -- Stripe: Abo sub_…, Kunde cus_…, Checkout-Sitzung cs_…
    anbieter_id text        UNIQUE,
    kunden_id   text,
    sitzung     text        UNIQUE,
    -- Zeit (Unix) des letzten angewendeten Stripe-Ereignisses: ältere Ereignisse ändern nichts mehr
    stand       bigint,
    url         text,
    erstellt    timestamptz NOT NULL DEFAULT now(),
    geaendert   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX abos_user ON abos (user_id);
-- Je Nutzer und Plan höchstens ein laufendes oder angefangenes Abo
CREATE UNIQUE INDEX abos_laufend ON abos (user_id, plan) WHERE status IN ('offen', 'aktiv', 'ueberfaellig');

GRANT SELECT, INSERT, UPDATE ON abos TO zahlung;
