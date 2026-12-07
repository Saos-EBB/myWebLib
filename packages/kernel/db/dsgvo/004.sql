-- Rechtstexte (Impressum, Datenschutz, AGB) mit Versionen je Sprache, nur anhängen (k11)
-- Eine veröffentlichte Fassung ändert sich nie: Zustimmungen in einwilligungen (zweck = art) verweisen auf die Version.
-- Neue Fassung = neue Zeile mit neuer Version. Gültig ist je Art die Version mit dem jüngsten gueltig_ab <= now().
CREATE TABLE rechtstexte (
    id          bigserial   PRIMARY KEY,
    art         text        NOT NULL CHECK (art IN ('impressum', 'datenschutz', 'agb')),
    version     text        NOT NULL CHECK (version ~ '^[0-9A-Za-z][0-9A-Za-z._-]{0,39}$'),
    sprache     text        NOT NULL CHECK (sprache ~ '^[a-z]{2}$'),
    titel       text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 200),
    -- Markdown-Untermenge (Überschriften, Absätze, Listen, Links), gerendert ohne HTML.
    inhalt      text        NOT NULL CHECK (length(inhalt) BETWEEN 1 AND 200000),
    -- true: angemeldete Nutzer müssen dieser Version zustimmen (AGB). Gleich für alle Sprachen einer Version.
    zustimmung  boolean     NOT NULL,
    gueltig_ab  timestamptz NOT NULL,
    -- Wer veröffentlicht hat, steht im Audit (rechtstext_veroeffentlicht), nicht hier: keine Personendaten.
    erstellt    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (art, version, sprache)
);
CREATE INDEX rechtstexte_gueltig ON rechtstexte (art, gueltig_ab DESC, id DESC);

-- Kein UPDATE/DELETE: Nachweis, welche Fassung wann galt.
GRANT SELECT, INSERT ON rechtstexte TO dsgvo;
GRANT USAGE ON SEQUENCE rechtstexte_id_seq TO dsgvo;
