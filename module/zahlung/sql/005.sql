-- Erstattungs-Schlüssel pro Zahlung eindeutig (zahlung Schritt 3c)
-- Vorher war `schluessel` GLOBAL eindeutig (003.sql). Dadurch konnte eine
-- zweite Zahlung mit demselben, aufruferseitig gewählten Schlüssel stumm die
-- Erstattung einer FREMDEN Zahlung zurückbekommen (Dedup-Lookup fand sie über
-- den Schlüssel allein). Die Eindeutigkeit gilt jetzt je (zahlung_id, schluessel):
-- derselbe Schlüssel meint dieselbe Erstattung NUR innerhalb derselben Zahlung.
ALTER TABLE erstattungen DROP CONSTRAINT erstattungen_schluessel_key;
ALTER TABLE erstattungen ADD CONSTRAINT erstattungen_zahlung_schluessel_key UNIQUE (zahlung_id, schluessel);
