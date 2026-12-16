-- F-upload: Dateiliste der Verwaltung, neueste zuerst (Keyset über erstellt, id).
CREATE INDEX dateien_erstellt ON dateien (erstellt DESC, id DESC);
