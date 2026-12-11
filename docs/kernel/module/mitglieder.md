# Modul `mitglieder`

Gruppe: Arbeit und Automatisierung · Plan A4 · Status in Arbeit

Mitgliederverwaltung für Vereine: Mitglieder und Mitgliedsarten, Jahresbeitrag als Rechnung, Zahlungsabgleich per CSV vom Konto, Mahnstufen, Einwilligungen, Export und Löschfrist. Ohne SEPA-Lastschrift (A4s) und ohne Dienstplan/Arbeitsverteilung (Entscheidung Saos, kommt in einem eigenen Plan). Details: `module/mitglieder/AGENTS.md`.

## Abhängigkeiten

- braucht: `rechnungen` (Port `offen_anlegen`, A4r). Es gibt keinen Import, nur `ctx.ports.rechnungen.offen_anlegen`.
- Kernel-Dienste: `ctx.db`, `ctx.mail`, `ctx.audit`, Cron
- Pakete: keine neuen (CSV-Parser selbst gebaut)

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
- `POST /beitraege {jahr}` (kasse) → `{ angelegt, vorhanden }`
- `POST /zahlungen/import` (kasse, Rohkörper `text/csv`, höchstens 2 MB, sonst 413), `GET /zahlungen?offen=1` (kasse; `offen=1` = Zahlungen ohne Zuordnung, sonst die letzten 500)

**Tabellen** (Schema `mitglieder`, keine Spalte `mandant`): `mitgliedsart`, `mitglied` (`user_id` unique), `beitrag` (unique `mitglied_id` + `jahr`), `zahlung` (unique `schluessel`), `einwilligung`. Löschen eines Mitglieds kaskadiert auf Beiträge, Zahlungen dieser Beiträge und Einwilligungen. Alle Beträge sind ganze Cent.

**Config (zod)** — alle Werte, die der Verein festlegt, haben keinen geratenen Standard:
- `loeschfristTage`: Zahl oder `null` (Standard). `null` = der Job `loeschen` tut nichts.
- `mahnstufen`: `[{ tageNachFaellig }]`, aufsteigend, Standard `[]` (keine Mahnung).
- `csv`: `null` (Standard) oder `{ trennzeichen, dezimal ("," | "."), datumsformat ("TT.MM.JJJJ" | "JJJJ-MM-TT"), spalten: { datum, betrag, verwendungszweck, auftraggeber? } }`. `spalten` nennt die Namen aus der Kopfzeile der Datei. Ohne `csv` antwortet der Import 400 „CSV-Spalten in der Config festlegen“, das Bankformat wird nie geraten.

**Mail:** `mahnung` (Zahlungserinnerung bzw. Mahnung n). **Audit:** `gemahnt` (Ziel Mitglieds-ID, Details Beitrag und Stufe), `geloescht` (nur Mitglieds-ID, kein Name).

## Ablauf

1. Beiträge: `POST /beitraege {jahr}` nimmt jedes Mitglied mit `eintritt_am ≤ 31.12.` und ohne Austritt vor dem 1.1. des Jahres. Je Mitglied eine Rechnung über den Port (`quelle "mitglieder"`, `quelleId "<mitgliedId>-<jahr>"`, eine Position aus der Mitgliedsart). Zweimal aufgerufen entsteht weder eine zweite Rechnung noch ein zweiter Beitrag (Idempotenz im Port plus UNIQUE). Mitgliedsarten mit Beitrag 0 bekommen keine Rechnung.
2. Zahlungsabgleich: Kopfzeile = Zeile 1, Fehlerzeilen werden mit Zeilennummer gemeldet, die guten laufen durch. Eine Zahlung ist Dublette, wenn ihr `schluessel` (SHA-256 über Datum, Betrag, Verwendungszweck, Auftraggeber und die laufende Nummer gleicher Zeilen in der Datei) schon da ist. Zuordnung: die Rechnungsnummer eines **offenen** Beitrags steht im Verwendungszweck (Großschreibung egal, an Wortgrenzen). `bezahlt_cent` wächst, ab dem vollen Betrag ist der Beitrag `bezahlt`. Nummer eines schon bezahlten Beitrags oder unbekannte Nummer: Zahlung ohne Zuordnung. Beträge werden als Zeichenkette in Cent gelesen, nie als Float; Beträge ≤ 0 sind Fehlerzeilen (nur Eingänge werden abgeglichen).
3. Mahnen (täglich 06:30 Wien): nur Beiträge mit Status `offen`, höchstens eine Stufe je Lauf. Stufe n ist fällig, wenn `faellig + mahnstufen[n].tageNachFaellig ≤ heute`; jede Stufe geht einmal raus. Ohne Mail-Adresse zählt die Stufe trotzdem, es geht nur keine Mail raus.
4. Löschen (täglich 03:45 Wien): bei `loeschfristTage` ≠ null werden Mitglieder mit `austritt_am + Frist < heute` gelöscht (strikt: am Fristtag noch nicht), höchstens 1000 je Lauf.

## DSGVO

- Export (Kernel `export(personId)` und `GET /:id/export`): Stammdaten, Mitgliedsart, Beiträge, Zahlungen dieser Beiträge, Einwilligungen.
- **RECHTLICH OFFEN:** Kernel-`loeschen(personId)` trennt nur die Verknüpfung (`user_id = null`). Die Mitgliedsdaten folgen der Löschfrist des Vereins (`loeschfristTage`), nicht dem Konto. Ob das für Art. 17 genügt, ist nicht geklärt. Rechnungen bleiben in `rechnungen` (gesetzliche Aufbewahrung); die Zahlungen im Modul gehen mit dem Mitglied.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| mitglied | vorname, nachname, email, adresse, user_id | Mitgliederverwaltung | bis Löschung (Frist aus Config) |
| beitrag | mitglied_id, rechnung_nummer | Beiträge und Mahnstand | bis Löschung |
| zahlung | auftraggeber, verwendungszweck | Zahlungsabgleich | bis Löschung |
| einwilligung | mitglied_id, typ | Nachweis | bis Löschung |

## Offen

- Keine UI, kein Dienstplan, kein SEPA (A4s), `bedarf` nicht gemessen.
- Die Rechnungsnummer im Verwendungszweck ist die einzige Zuordnung; Überzahlungen bleiben auf dem Beitrag stehen (`bezahlt_cent > betrag_cent`).
