-- U-s3b: Kleinunternehmer-Hinweis als Snapshot in der Rechnung (Hinweistext zum Zeitpunkt der Rechnung).
-- ADD COLUMN ohne Standard löst den BEFORE-UPDATE-Trigger nicht aus; vorhandene Zeilen bekommen NULL (= mit USt wie bisher).
ALTER TABLE rechnungen ADD COLUMN steuerhinweis text
    CHECK (steuerhinweis IS NULL OR (steuer_cent = 0 AND length(steuerhinweis) BETWEEN 1 AND 300));
