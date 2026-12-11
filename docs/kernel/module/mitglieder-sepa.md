# SEPA-Lastschrift im Modul `mitglieder`

Plan A4s · Modul 5 · Gehört zu `mitglieder.md`. Erzeugt pain.008-Dateien zum Einreichen bei der Bank. Das Modul reicht nichts ein und bucht nichts: Der Beitrag bleibt offen, bis die Zahlung über den CSV-Abgleich ankommt.

## Ablauf

1. Config `sepa` des Vereins füllen: `version` (nur `"pain.008.001.08"`), `glaeubigerId`, `glaeubigerName`, `glaeubigerIban`, optional `glaeubigerBic`. Ungültige Prüfziffern verhindern den Start. **Version und Gläubiger-Daten legt der Verein fest, nie raten.**
2. Mandat je Mitglied: `POST /api/mitglieder/:id/mandate { mandatsId, kontoinhaber, iban, bic?, unterschriebenAm, einmalig? }`. Mandats-ID ohne Leerzeichen, Kontoinhaber muss nach dem Umsetzen auf den SEPA-Zeichensatz einen Namen behalten; falsche IBAN → 400, zweites aktives Mandat → 409. Widerruf: `POST /api/mitglieder/mandate/:mid/widerruf`.
3. Beiträge anlegen (`POST /beitraege {jahr}`), dann Lauf: `POST /api/mitglieder/lastschrift { einzugAm }`. Der erste Lauf liefert `ersterLauf: true` und einen Hinweis auf diese Prüfliste.
4. Datei holen: `GET /api/mitglieder/lastschrift/:id/xml` (`application/xml`), bei der Bank einreichen.
5. Nach dem Einzug kommen die Eingänge über den Kontoauszug (CSV-Import); der Verwendungszweck ist die Rechnungsnummer.

Regeln: Eingezogen wird der Restbetrag (`betrag − bezahlt`, nur > 0). Ein Beitrag steht höchstens in einem Lauf (unique). Widerrufene Mandate werden nicht eingezogen. Ein Einmal-Mandat zieht nur einmal ein. Hat das Mitglied ein Austrittsdatum, ist der Einzug FNAL.

## Prüfliste vor dem ersten Echtlauf

- [ ] Bank fragen, welche pain.008-Version sie will (es gibt auch eine österreichische Variante). Das Modul kann nur `pain.008.001.08`; verlangt die Bank etwas anderes, muss das Modul erweitert werden. Die Version **mit der Bank klären**, bevor `sepa.version` gesetzt wird.
- [ ] IBAN-Prüfsumme (Mod 97) bei jeder Eingabe: Mandat und Config prüfen sie, falsche IBAN wird abgelehnt.
- [ ] Creditor-ID des Vereins inklusive Prüfziffer: die Config prüft sie beim Laden. Ob die ID bei der Bundesbank/FMA beantragt und gültig ist, prüft nur der Mensch.
- [ ] Pro Mitglied Mandats-ID und Unterschriftsdatum gespeichert (Pflichtfelder des Mandats). Das unterschriebene Mandat selbst liegt beim Verein.
- [ ] Sequenztyp richtig: FRST (erste), RCUR (wiederkehrend), OOFF (einmalig), FNAL (letzte). Wird aus den früheren Läufen abgeleitet; Läufe, die nicht über das Modul liefen (frühere Einzüge woanders), kennt es nicht. Dann ersten Einzug im Modul bewusst prüfen (FRST statt RCUR).
- [ ] Erzeugte Datei gegen das XSD der Bank validieren. Das XSD liegt nur lokal unter `module/mitglieder/xsd/pain.008.001.08.xsd` oder per `SEPA_XSD_PAIN008`, **nie im Repo** (ISO-Schema, nicht frei weitergebbar). Ohne Datei ist der XSD-Test übersprungen, in der CI läuft er nicht. Prüfen mit `xmllint --noout --schema <xsd> <datei.xml>`.
- [ ] Testdatei mit 1–2 Buchungen bei der Bank einreichen, bevor alle Mitglieder drin sind.

## Hinweise

- Das Modul bildet pain.008.001.08 nach dem ISO-Schema nach; ohne XSD vor Ort ist es nicht gegen das Original geprüft. Banken und Länder (Österreich, Deutschland) haben eigene Vorgaben (Implementation Guidelines), die vorab zu lesen sind.
- Zeichen in Namen und Verwendungszweck werden auf den SEPA-Zeichensatz gebracht (Umlaute `ae/oe/ue/ss`, `&` → `+`, Rest → Leerzeichen) und gekürzt. Prüfen, ob der Name auf dem Auszug erkennbar bleibt.
- Die gespeicherte Datei enthält Namen und IBAN und bleibt beim Löschen eines Mitglieds stehen. RECHTLICH OFFEN: Aufbewahrung und Löschung klären.
- SEPA-Länder der IBAN-Prüfung: AD AL AT BE BG CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MC ME MK MT NL NO PL PT RO RS SE SI SK SM VA.
