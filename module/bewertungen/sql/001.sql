-- Produktbewertungen mit Freigabe (Handoff module/bewertungen, Schritt 1)
-- produkt_id, bestellung_id und user_id sind IDs aus fremden Schemas (katalog, bestellung, konto) ohne Fremdschlüssel.
-- Gelöscht wird über konto.geloescht, loeschen oder die Routen. Abgelehnt = gelöscht, der Grund steht im Audit.
CREATE TABLE bewertungen (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    produkt_id     uuid        NOT NULL,
    bestellung_id  uuid        NOT NULL,
    user_id        uuid,
    anzeigename    text        CHECK (length(anzeigename) BETWEEN 1 AND 40),
    sterne         smallint    NOT NULL CHECK (sterne BETWEEN 1 AND 5),
    text           text        CHECK (length(text) <= 1000),
    status         text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'frei')),
    erstellt       timestamptz NOT NULL DEFAULT now(),
    geaendert      timestamptz NOT NULL DEFAULT now(),
    freigegeben_am timestamptz,
    CHECK ((status = 'frei') = (freigegeben_am IS NOT NULL)),
    UNIQUE (produkt_id, bestellung_id)
);
-- Eine Bewertung je Käufer und Artikel (S3: PK product_id, user_id); erneut bewerten überschreibt.
CREATE UNIQUE INDEX bewertungen_produkt_user ON bewertungen (produkt_id, user_id) WHERE user_id IS NOT NULL;
-- Öffentliche Liste (Keyset) und Admin-Liste
CREATE INDEX bewertungen_frei ON bewertungen (produkt_id, erstellt DESC, id DESC) WHERE status = 'frei';
CREATE INDEX bewertungen_status ON bewertungen (status, erstellt DESC, id DESC);
CREATE INDEX bewertungen_user ON bewertungen (user_id);
CREATE INDEX bewertungen_bestellung ON bewertungen (bestellung_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON bewertungen TO bewertungen;
