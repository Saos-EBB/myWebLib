-- BM25 (Handoff module/suche, Schritt 3): Wortstämme je Eintrag und gewichtete Länge.
-- Bestehende Zeilen haben laenge 0 und keine terme: sie bleiben über Trigramme findbar, `neuaufbau` füllt sie nach.
ALTER TABLE eintraege ADD COLUMN laenge int NOT NULL DEFAULT 0 CHECK (laenge >= 0);

CREATE TABLE terme (
    modul   text NOT NULL,
    ref_id  text NOT NULL,
    term    text NOT NULL CHECK (length(term) BETWEEN 2 AND 100),
    anzahl  int  NOT NULL CHECK (anzahl > 0),
    PRIMARY KEY (modul, ref_id, term),
    FOREIGN KEY (modul, ref_id) REFERENCES eintraege (modul, ref_id) ON DELETE CASCADE
);
CREATE INDEX terme_term ON terme (term);

GRANT SELECT, INSERT, UPDATE, DELETE ON terme TO suche;
