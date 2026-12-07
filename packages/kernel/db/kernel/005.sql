-- kernel.einstellungen: Laufzeit-Einstellungen des Owners je Modul und Feld, überschreiben tenant.json (k09)
CREATE TABLE kernel.einstellungen (
    -- Modulname wie im Manifest (mit Bindestrich).
    modul text NOT NULL,
    -- Feld der Modul-Config, das im Manifest unter `laufzeit` steht (prüft der Kernel beim Schreiben).
    feld text NOT NULL,
    wert jsonb NOT NULL,
    geaendert timestamptz NOT NULL DEFAULT now(),
    geaendert_von uuid,
    PRIMARY KEY (modul, feld)
);
-- Nur der Kernel liest und schreibt (Admin-API); Module bekommen die Werte über ctx.einstellungen.
GRANT SELECT, INSERT, UPDATE, DELETE ON kernel.einstellungen TO mylib_kernel;
-- Änderungen protokolliert der Kernel selbst im Audit (modul = mylib_kernel).
GRANT EXECUTE ON FUNCTION kernel.audit_log(text, text, text, jsonb) TO mylib_kernel;
