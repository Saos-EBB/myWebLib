-- Ort am Beitrag (Nachzug Umkreis). orte ist ein anderes Schema: kein Fremdschlüssel, orte löscht nie Orte.
-- ort_name ist ein Schnappschuss beim Anlegen, damit die Anzeige ohne Port und nach Abschalten von orte geht.
ALTER TABLE beitraege
    ADD COLUMN ort_id bigint,
    ADD COLUMN ort_name text CHECK (length(ort_name) BETWEEN 1 AND 200),
    ADD CONSTRAINT beitraege_ort_paar CHECK ((ort_id IS NULL) = (ort_name IS NULL));
CREATE INDEX beitraege_ort ON beitraege (ort_id, erstellt DESC, id DESC) WHERE ort_id IS NOT NULL;
