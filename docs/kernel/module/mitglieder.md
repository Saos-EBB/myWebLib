# Modul `mitglieder`

Gruppe: Arbeit und Automatisierung · Plan A4 · Status live (0.3.0)

Mitgliederverwaltung für Vereine: Mitglieder und Mitgliedsarten, Jahresbeitrag als Rechnung, Zahlungsabgleich per CSV vom Konto, Mahnstufen, Einwilligungen, Export und Löschfrist. Mit SEPA-Lastschrift (A4s, `docs/kernel/module/mitglieder-sepa.md`), ohne Dienstplan/Arbeitsverteilung (Entscheidung Saos, kommt in einem eigenen Plan). Details: `module/mitglieder/AGENTS.md`.

## Abhängigkeiten

- braucht: `rechnungen` (Port `offen_anlegen`, A4r). Es gibt keinen Import, nur `ctx.ports.rechnungen.offen_anlegen`.
- Kernel-Dienste: `ctx.db`, `ctx.mail`, `ctx.audit`, Cron
- Pakete: `fast-xml-parser` 5.12.1 (MIT, pain.008-XML; CSV-Parser selbst gebaut)

## Rollen einrichten

Das Modul bringt nur Rechte, keine Rollen. In den Kernel-Rollen (`konto.rollen`) anlegen:

| Rolle | Rechte |
|---|---|
| Obmann | `mitglieder.lesen`, `mitglieder.verwalten` |
| Kassier | `mitglieder.lesen`, `mitglieder.kasse` |
| Mitglied | keine: ein angemeldeter Nutzer, dessen `user_id` an einer Mitgliedszeile hängt, sieht über `GET /api/mitglieder/ich` nur das Eigene |

## Bringt mit

**Routen** (`/api/mitglieder`)
- `GET /` (lesen), `GET /:id` (lesen), `GET /:id/export` (lesen, JSON aller Daten)
- `POST /`, `PATCH /:id`, `POST /:id/austritt {datum}` (verwalten)
- `GET /arten`, `POST /arten {name, beitragCent, steuersatz}` (verwalten)
- `POST /:id/einwilligungen {typ}`, `POST /:id/einwilligungen/:eid/widerruf` (Verwalter oder das Mitglied selbst; fremde Mitglieder: 404)
- `GET /ich` (angemeldet; ohne Mitgliedszeile 404)
- SEPA (kasse): `POST /:id/mandate`, `POST /mandate/:mid/widerruf`, `POST /lastschrift {einzugAm}`, `GET /lastschrift/:id/xml`. Ablauf und Prüfliste: `mitglieder-sepa.md`
- `POST /beitraege {jahr}` (kasse) → `{ angelegt, vorhanden }`
- `GET /beitraege?jahr=&offen=1` (kasse): alle Beiträge mit Namen (`id, mitglied_id, vorname, nachname, jahr, betrag_cent, bezahlt_cent, status, mahnstufe, faellig, rechnung_id, rechnung_nummer`), nach Fälligkeit und Name, höchstens 5000; `jahr` 1900–2200, `offen=1` nur offene; unbekannte Parameter 400
- `GET /lastschrift` (kasse): Läufe `id, msg_id, einzug_am, anzahl, summe_cent, erstellt` ohne `xml`, neueste zuerst, höchstens 500
- Jeder Beitrag in `GET /ich`, `GET /:id`, Export und Kernel-`export` trägt zusätzlich `rechnung_id` (für den PDF-Link `/api/rechnungen/<id>/pdf`)
- `POST /zahlungen/import` (kasse, Rohkörper `text/csv`, höchstens 2 MB, sonst 413), `GET /zahlungen?offen=1` (kasse; `offen=1` = Zahlungen ohne Zuordnung, sonst die letzten 500)

**Tabellen** (Schema `mitglieder`, keine Spalte `mandant`): `mitgliedsart`, `mitglied` (`user_id` unique), `beitrag` (unique `mitglied_id` + `jahr`), `zahlung` (unique `schluessel`), `einwilligung`, `mandat` (höchstens ein aktives je Mitglied), `lastschrift_lauf` (gespeicherte Datei), `lastschrift_posten` (unique `beitrag_id`). Löschen eines Mitglieds kaskadiert auf Beiträge, Zahlungen dieser Beiträge, Einwilligungen, Mandate und deren Posten; die gespeicherte Lauf-Datei (`xml`) bleibt. Alle Beträge sind ganze Cent.

**Config (zod)** — alle Werte, die der Verein festlegt, haben keinen geratenen Standard:
- `loeschfristTage`: Zahl oder `null` (Standard). `null` = der Job `loeschen` tut nichts.
- `mahnstufen`: `[{ tageNachFaellig }]`, aufsteigend, Standard `[]` (keine Mahnung).
- `csv`: `null` (Standard) oder `{ trennzeichen, dezimal ("," | "."), datumsformat ("TT.MM.JJJJ" | "JJJJ-MM-TT"), spalten: { datum, betrag, verwendungszweck, auftraggeber? } }`. `spalten` nennt die Namen aus der Kopfzeile der Datei. Ohne `csv` antwortet der Import 400 „CSV-Spalten in der Config festlegen“, das Bankformat wird nie geraten.
- `sepa`: `{ version: "pain.008.001.08" | null, glaeubigerId, glaeubigerName, glaeubigerIban, glaeubigerBic }`, alles Standard `null`. Ungültige Gläubiger-ID oder IBAN (Prüfziffer) = Fehler beim Laden. Ohne `version` antwortet der Lauf 400 „… Version mit der Bank klären“, ohne ID/Name/IBAN 400 „… in der Config festlegen“.

**Mail:** `mahnung` (Zahlungserinnerung bzw. Mahnung n). **Audit:** `lastschrift_erzeugt` (Lauf-ID, Anzahl, Summe), `gemahnt` (Ziel Mitglieds-ID, Details Beitrag und Stufe), `geloescht` (nur Mitglieds-ID, kein Name).

## Ablauf

1. Beiträge: `POST /beitraege {jahr}` nimmt jedes Mitglied mit `eintritt_am ≤ 31.12.` und ohne Austritt vor dem 1.1. des Jahres. Je Mitglied eine Rechnung über den Port (`quelle "mitglieder"`, `quelleId "<mitgliedId>-<jahr>"`, eine Position aus der Mitgliedsart). Zweimal aufgerufen entsteht weder eine zweite Rechnung noch ein zweiter Beitrag (Idempotenz im Port plus UNIQUE). Mitgliedsarten mit Beitrag 0 bekommen keine Rechnung.
2. Zahlungsabgleich: Kopfzeile = Zeile 1, Fehlerzeilen werden mit Zeilennummer gemeldet, die guten laufen durch. Eine Zahlung ist Dublette, wenn ihr `schluessel` (SHA-256 über Datum, Betrag, Verwendungszweck, Auftraggeber und die laufende Nummer gleicher Zeilen in der Datei) schon da ist. Zuordnung: die Rechnungsnummer eines **offenen** Beitrags steht im Verwendungszweck (Großschreibung egal, an Wortgrenzen). `bezahlt_cent` wächst, ab dem vollen Betrag ist der Beitrag `bezahlt`. Nummer eines schon bezahlten Beitrags oder unbekannte Nummer: Zahlung ohne Zuordnung. Beträge werden als Zeichenkette in Cent gelesen, nie als Float; Beträge ≤ 0 sind Fehlerzeilen (nur Eingänge werden abgeglichen).
3. Mahnen (täglich 06:30 Wien): nur Beiträge mit Status `offen`, höchstens eine Stufe je Lauf. Stufe n ist fällig, wenn `faellig + mahnstufen[n].tageNachFaellig ≤ heute`; jede Stufe geht einmal raus. Ohne Mail-Adresse zählt die Stufe trotzdem, es geht nur keine Mail raus.
4. Löschen (täglich 03:45 Wien): bei `loeschfristTage` ≠ null werden Mitglieder mit `austritt_am + Frist < heute` gelöscht (strikt: am Fristtag noch nicht), höchstens 1000 je Lauf.

5. Lastschrift (`POST /lastschrift`): alle offenen Beiträge mit aktivem Mandat, die in keinem Lauf stehen; eingezogen wird der Restbetrag (`betrag_cent − bezahlt_cent`, nur > 0). Sequenztyp je Mandat aus den Posten früherer Läufe (OOFF bei einmaligem Mandat, FNAL bei Austrittsdatum, sonst FRST/RCUR; mehrere Beiträge desselben Mandats in einem Lauf: nur der erste FRST). Ein Einmal-Mandat zieht nur einmal ein. Der Beitrag bleibt offen, bezahlt wird er über den Zahlungsabgleich (Schritt 2).

## DSGVO

- Export (Kernel `export(personId)` und `GET /:id/export`): Stammdaten, Mitgliedsart, Beiträge, Zahlungen dieser Beiträge, Einwilligungen, Mandate.
- **RECHTLICH OFFEN:** Kernel-`loeschen(personId)` trennt nur die Verknüpfung (`user_id = null`). Die Mitgliedsdaten folgen der Löschfrist des Vereins (`loeschfristTage`), nicht dem Konto. Ob das für Art. 17 genügt, ist nicht geklärt. Rechnungen bleiben in `rechnungen` (gesetzliche Aufbewahrung); die Zahlungen im Modul gehen mit dem Mitglied.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| mitglied | vorname, nachname, email, adresse, user_id | Mitgliederverwaltung | bis Löschung (Frist aus Config) |
| beitrag | mitglied_id, rechnung_nummer | Beiträge und Mahnstand | bis Löschung |
| zahlung | auftraggeber, verwendungszweck | Zahlungsabgleich | bis Löschung |
| einwilligung | mitglied_id, typ | Nachweis | bis Löschung |
| mandat | mitglied_id, mandats_id, kontoinhaber, iban, bic | SEPA-Mandat | bis Löschung |
| lastschrift_lauf | xml (Namen, IBAN, Beträge) | gespeicherte Lastschriftdatei | bis Löschung; bleibt beim Löschen des Mitglieds stehen (RECHTLICH OFFEN: Aufbewahrung/Löschung klären) |
| lastschrift_posten | mandat_id, beitrag_id | Einzug eines Beitrags | bis Löschung |

## Seiten (UI über `@mylib/web`, Tokens, `module/mitglieder/ui`, `css/mitglieder.css`)

- `/mitglieder/ich` (angemeldet): eigene Stammdaten, Beiträge mit PDF-Link, Mandate (IBAN gekürzt), Einwilligungen mit „Widerrufen“. Ohne Mitgliedschaft ein Hinweis. Kein Navigationseintrag (ein Eintrag ohne Recht wäre für Gäste sichtbar), der Mandant verlinkt die Seite selbst.
- Admin unter `/admin/mitglieder`: Liste (`lesen`; Neues Mitglied mit `verwalten`), `/:id` Detail (Bearbeiten, Austritt, Einwilligung mit `verwalten`; Mandat anlegen und widerrufen mit `kasse`; Export-Link), `/arten` (`verwalten`), `/kasse` (`kasse`: Beiträge anlegen, offene Beiträge, CSV-Import, Zahlungen ohne Zuordnung), `/lastschrift` (`kasse`: Lauf erzeugen, Hinweis „erster Lauf“ bleibt stehen, Läufe mit XML-Download). Knöpfe ohne Recht fehlen, geschützt ist nur das Backend.

## Offen


- Kein Dienstplan (gehört zu `auftraege`). Keine UI zum manuellen Zuordnen von Zahlungen, zum Bearbeiten von Mitgliedsarten und für die Config (läuft über die Kernel-Einstellungen). SEPA: keine Rückläufer (Rücklastschrift), kein pain.002, keine Prüfung, ob `einzugAm` weit genug in der Zukunft liegt, kein XSD im Repo (nur lokal).
- Die Rechnungsnummer im Verwendungszweck ist die einzige Zuordnung; Überzahlungen bleiben auf dem Beitrag stehen (`bezahlt_cent > betrag_cent`).
