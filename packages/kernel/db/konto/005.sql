-- Nutzer sperren (Admin, mit Grund)
ALTER TABLE nutzer ADD COLUMN gesperrt timestamptz;
ALTER TABLE nutzer ADD COLUMN gesperrt_grund text;
ALTER TABLE nutzer ADD CHECK ((gesperrt IS NULL) = (gesperrt_grund IS NULL));
