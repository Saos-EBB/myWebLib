# Beispiel-Kernels

Vier Mandanten mit ihren Modulen. Der Ablaufplan darunter ist mit derselben Logik erzeugt, die der Kernel beim Start nutzt (k03). Erzeugt aus `module/*.md`-Daten, nicht von Hand.

Alle vier haben dieselben Kernel-Teile (k01–k14). Nur die Modulliste in `tenant.json` unterscheidet sich.

## halde: Produktseite (heute S2)

Ein Produkt mit Varianten, Gast-Kasse, Kontakt, Newsletter.

```json
{ "module": { "inhalte": {}, "web-kit": {}, "kontakt": {}, "newsletter": {}, "medien": {}, "katalog": {}, "bestellung": {}, "zahlung": {} } }
```

**Startreihenfolge** (Kahn, Gleichstand alphabetisch, wie `packages/kernel/src/loader.ts`):

1. `kontakt`: Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).
2. `medien`: Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.
3. `inhalte`: Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne. (nutzt `medien`)
4. `katalog`: Produkte, Varianten, Bilder, Preise, CSV-Import. (braucht `medien`)
5. `newsletter`: Newsletter mit Double Opt-in, Abmelden mit einem Klick.
6. `web-kit`: Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.
7. `zahlung`: Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.
8. `bestellung`: Warenkorb, Checkout (Gast und Konto), Rabattcodes, Bestellstatus, Versand. (braucht `katalog`, `zahlung`)

**Event-Fluss**

- `zahlung.eingegangen` → `bestellung`
- `zahlung.erstattet` → `bestellung`
- `bestellung.aufgegeben` → `katalog`
- ohne Hörer in diesem Mandanten: `kontakt.anfrage_eingegangen`, `kontakt.angebot_angenommen`, `medien.hochgeladen`, `inhalte.seite_geaendert`, `katalog.produkt_geaendert`, `katalog.bestand_niedrig`, `newsletter.angemeldet`, `zahlung.fehlgeschlagen`, `zahlung.abo_geaendert`, `bestellung.bezahlt`, `bestellung.versendet`, `bestellung.storniert`
- wird gehört, aber niemand sendet hier: `reklamation.erstattung_angefordert`, `studio.freigegeben`

**Jobs**

- `kontakt`: abgelaufene Anfragen löschen (täglich)
- `medien`: Varianten erzeugen (sharp, Queue)
- `newsletter`: Versand einer Ausgabe in Stapeln (Queue)
- `zahlung`: externe Erstattungen abgleichen (täglich)
- `bestellung`: unbezahlte Bestellungen verfallen lassen
- `bestellung`: Nachfass-Mail (einmalig)

**Personendaten (Verarbeitungsverzeichnis-Auszug)**

- `kontakt.anfragen`: name, email, telefon, nachricht (Frist aus config (Vorschlag 12 Monate nach Abschluss))
- `kontakt.angebote`: name, email, adresse (Frist aus config)
- `medien.medien`: besitzer_id, ggf. Personen auf Bildern (bis Löschung durch Besitzer)
- `newsletter.abonnenten`: email, bestaetigt_am, ip_hash (bis Abmeldung, danach sofort löschen)
- `zahlung.zahlungen`: stripe_kunden_id, email (gesetzlich)
- `zahlung.abos`: user_id (bis Vertragsende + gesetzlich)
- `bestellung.bestellungen`: name, email, telefon, liefer-/rechnungsadresse (gesetzlich (Frist im PR mit Quelle belegen))

**Graph** (durchgezogen = startet vorher, gestrichelt = Event)

```mermaid
graph LR
  medien --> inhalte
  medien --> katalog
  katalog --> bestellung
  zahlung --> bestellung
  zahlung -. eingegangen .-> bestellung
  zahlung -. erstattet .-> bestellung
  bestellung -. aufgegeben .-> katalog
  kontakt
  newsletter
  web_kit
```

## maschenwerk: Shop (heute S3)

Voller Shop mit Rechnung, Reklamation, Bewertungen und Suche.

```json
{ "module": { "inhalte": {}, "web-kit": {}, "kontakt": {}, "newsletter": {}, "medien": {}, "katalog": {}, "bestellung": {}, "zahlung": {}, "rechnungen": {}, "reklamation": {}, "bewertungen": {}, "suche": {}, "studio": {} } }
```

**Startreihenfolge** (Kahn, Gleichstand alphabetisch, wie `packages/kernel/src/loader.ts`):

1. `kontakt`: Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).
2. `medien`: Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.
3. `inhalte`: Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne. (nutzt `medien`)
4. `katalog`: Produkte, Varianten, Bilder, Preise, CSV-Import. (braucht `medien`)
5. `bewertungen`: Produktbewertungen mit Freigabe. (braucht `katalog`)
6. `newsletter`: Newsletter mit Double Opt-in, Abmelden mit einem Klick.
7. `rechnungen`: Rechnung und Lieferschein als PDF, lückenlose Nummern, Storno als Gegenrechnung.
8. `studio`: Owner-Tools: Inhalte, Bilder, Layout aus Liste, Tokens im Rahmen. (braucht `inhalte`; nutzt `medien`)
9. `suche`: Volltextsuche über Module: Trigram in Postgres, BM25 für Texte.
10. `web-kit`: Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.
11. `zahlung`: Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.
12. `bestellung`: Warenkorb, Checkout (Gast und Konto), Rabattcodes, Bestellstatus, Versand. (braucht `katalog`, `zahlung`)
13. `reklamation`: Reklamationsfälle zu Bestellungen, Erstattung anstoßen. (braucht `bestellung`; nutzt `medien`)

**Event-Fluss**

- `inhalte.seite_geaendert` → `suche`
- `katalog.produkt_geaendert` → `suche`
- `studio.freigegeben` → `inhalte`
- `zahlung.eingegangen` → `bestellung`
- `zahlung.erstattet` → `bestellung`, `reklamation`
- `bestellung.aufgegeben` → `katalog`
- `bestellung.bezahlt` → `rechnungen`
- `reklamation.erstattung_angefordert` → `zahlung`
- ohne Hörer in diesem Mandanten: `kontakt.anfrage_eingegangen`, `kontakt.angebot_angenommen`, `medien.hochgeladen`, `katalog.bestand_niedrig`, `bewertungen.eingegangen`, `newsletter.angemeldet`, `rechnungen.erstellt`, `zahlung.fehlgeschlagen`, `zahlung.abo_geaendert`, `bestellung.versendet`, `bestellung.storniert`, `reklamation.eroeffnet`
- wird gehört, aber niemand sendet hier: `auftraege.abgeschlossen`, `board.antwort`

**Jobs**

- `kontakt`: abgelaufene Anfragen löschen (täglich)
- `medien`: Varianten erzeugen (sharp, Queue)
- `newsletter`: Versand einer Ausgabe in Stapeln (Queue)
- `rechnungen`: PDF erzeugen und mailen (Queue)
- `suche`: Neuaufbau
- `zahlung`: externe Erstattungen abgleichen (täglich)
- `bestellung`: unbezahlte Bestellungen verfallen lassen
- `bestellung`: Nachfass-Mail (einmalig)

**Personendaten (Verarbeitungsverzeichnis-Auszug)**

- `kontakt.anfragen`: name, email, telefon, nachricht (Frist aus config (Vorschlag 12 Monate nach Abschluss))
- `kontakt.angebote`: name, email, adresse (Frist aus config)
- `medien.medien`: besitzer_id, ggf. Personen auf Bildern (bis Löschung durch Besitzer)
- `bewertungen.bewertungen`: anzeigename, text, user_id (bis Löschung durch Person)
- `newsletter.abonnenten`: email, bestaetigt_am, ip_hash (bis Abmeldung, danach sofort löschen)
- `rechnungen.rechnungen`: name, adresse, email (gesetzlich: nicht löschen, nur sperren)
- `studio.entwuerfe`: autor_id (Vorschlag 12 Monate)
- `suche.index`: abhängig vom Quellmodul (wie Quellmodul)
- `zahlung.zahlungen`: stripe_kunden_id, email (gesetzlich)
- `zahlung.abos`: user_id (bis Vertragsende + gesetzlich)
- `bestellung.bestellungen`: name, email, telefon, liefer-/rechnungsadresse (gesetzlich (Frist im PR mit Quelle belegen))
- `reklamation.faelle`: name, email, beschreibung, fotos (medien-ID) (Frist aus config)

**Graph** (durchgezogen = startet vorher, gestrichelt = Event)

```mermaid
graph LR
  medien --> inhalte
  medien --> katalog
  katalog --> bewertungen
  inhalte --> studio
  medien --> studio
  katalog --> bestellung
  zahlung --> bestellung
  bestellung --> reklamation
  medien --> reklamation
  inhalte -. seite_geaendert .-> suche
  katalog -. produkt_geaendert .-> suche
  studio -. freigegeben .-> inhalte
  zahlung -. eingegangen .-> bestellung
  zahlung -. erstattet .-> bestellung
  zahlung -. erstattet .-> reklamation
  bestellung -. aufgegeben .-> katalog
  bestellung -. bezahlt .-> rechnungen
  reklamation -. erstattung_angefordert .-> zahlung
  kontakt
  newsletter
  web_kit
```

## kiez: Community (heute S4)

Nachbarschafts-Community mit Board, Chat, Matching.

```json
{ "module": { "inhalte": {}, "web-kit": {}, "medien": {}, "profil": {}, "chat": {}, "benachrichtigungen": {}, "matching": {}, "board": {}, "orgs": {}, "moderation": {}, "support": {}, "orte": {} } }
```

**Startreihenfolge** (Kahn, Gleichstand alphabetisch, wie `packages/kernel/src/loader.ts`):

1. `benachrichtigungen`: Glocke in der App: sammelt Events anderer Module, liefert per Kernel-SSE aus.
2. `medien`: Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.
3. `inhalte`: Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne. (nutzt `medien`)
4. `moderation`: Meldungen, Strikes, Sperren, Wortfilter.
5. `orte`: Städte, Umkreissuche mit PostGIS.
6. `profil`: Öffentliches Profil zum Konto: Anzeigename, Bild, Texte, Sichtbarkeit. (nutzt `medien`, `orte`)
7. `board`: Schwarzes Brett: Beiträge und Antworten. (braucht `profil`; nutzt `moderation`, `orte`)
8. `chat`: Direkt- und Gruppennachrichten. (braucht `profil`; nutzt `moderation`, `medien`)
9. `matching`: Entdecken/Swipen, gegenseitige Treffer. (braucht `profil`; nutzt `orte`)
10. `orgs`: Organisationen und Care (Betreuer, Mitglieder). (braucht `profil`)
11. `support`: Support-Tickets zwischen Nutzer und Betreiber.
12. `web-kit`: Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.

**Event-Fluss**

- `moderation.gesperrt` → `chat`, `matching`
- `board.antwort` → `benachrichtigungen`
- `board.gemeldet` → `moderation`
- `chat.nachricht_gesendet` → `benachrichtigungen`
- `chat.gemeldet` → `moderation`
- `matching.treffer` → `benachrichtigungen`
- `support.antwort` → `benachrichtigungen`
- ohne Hörer in diesem Mandanten: `medien.hochgeladen`, `inhalte.seite_geaendert`, `profil.geaendert`, `orgs.mitglied_hinzugefuegt`
- wird gehört, aber niemand sendet hier: `bewertungen.eingegangen`, `studio.freigegeben`

**Jobs**

- `benachrichtigungen`: alte löschen (täglich)
- `medien`: Varianten erzeugen (sharp, Queue)
- `moderation`: Auto-Sperre nach Meldungen prüfen

**Personendaten (Verarbeitungsverzeichnis-Auszug)**

- `benachrichtigungen.benachrichtigungen`: user_id, text (Vorschlag 90 Tage)
- `medien.medien`: besitzer_id, ggf. Personen auf Bildern (bis Löschung durch Besitzer)
- `moderation.meldungen`: melder_id, gemeldeter_id, grund (Vorschlag 12 Monate)
- `profil.profile`: anzeigename, bild, freitext, ort (bis Kontolöschung)
- `board.beitraege`: user_id, text (bis Löschung)
- `chat.nachrichten`: inhalt, absender_id (bis Löschung durch Person oder Konto)
- `matching.swipes`: user_id, ziel_id (bis Kontolöschung)
- `orgs.mitgliedschaften`: user_id, rolle (bis Austritt)
- `support.tickets`: user_id, email, text (Vorschlag 12 Monate nach Abschluss)

**Graph** (durchgezogen = startet vorher, gestrichelt = Event)

```mermaid
graph LR
  medien --> inhalte
  medien --> profil
  orte --> profil
  moderation --> board
  orte --> board
  profil --> board
  medien --> chat
  moderation --> chat
  profil --> chat
  orte --> matching
  profil --> matching
  profil --> orgs
  moderation -. gesperrt .-> chat
  moderation -. gesperrt .-> matching
  board -. antwort .-> benachrichtigungen
  board -. gemeldet .-> moderation
  chat -. nachricht_gesendet .-> benachrichtigungen
  chat -. gemeldet .-> moderation
  matching -. treffer .-> benachrichtigungen
  support -. antwort .-> benachrichtigungen
  web_kit
```

## werkstatt (neu, Beispiel): Handwerksbetrieb mit Automatisierung

Mails einstufen, Entwürfe, Termine, Aufträge verteilen, Rechnungen. Kein bestehender Mandant.

```json
{ "module": { "inhalte": {}, "web-kit": {}, "kontakt": {}, "medien": {}, "llm": {}, "automation": {}, "mail-eingang": {}, "kalender": {}, "auftraege": {}, "rechnungen": {}, "studio": {} } }
```

**Startreihenfolge** (Kahn, Gleichstand alphabetisch, wie `packages/kernel/src/loader.ts`):

1. `kalender`: Termine, Erinnerungen, iCal und CalDAV-Sync.
2. `kontakt`: Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).
3. `llm`: Gemeinsamer Dienst für alle Module: lokaler Modellserver pro Mandant, Modell-Schalter, Klassifizierer.
4. `automation`: Motor: Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Korrektur = Label, Bench entscheidet). (braucht `llm`)
5. `auftraege`: Aufträge einstufen (KI) und nach Regeln verteilen (keine KI), Warnung bei Unterbelegung. (braucht `automation`; nutzt `kalender`)
6. `mail-eingang`: Postfach per IMAP lesen, einstufen lassen, Antwort-Entwürfe, Freigabe vor Senden. (braucht `automation`)
7. `medien`: Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.
8. `inhalte`: Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne. (nutzt `medien`)
9. `rechnungen`: Rechnung und Lieferschein als PDF, lückenlose Nummern, Storno als Gegenrechnung.
10. `studio`: Owner-Tools: Inhalte, Bilder, Layout aus Liste, Tokens im Rahmen. (braucht `inhalte`; nutzt `medien`)
11. `web-kit`: Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.

**Event-Fluss**

- `kontakt.anfrage_eingegangen` → `automation`
- `automation.eingestuft` → `auftraege`
- `automation.aktion` → `mail-eingang`, `kalender`
- `auftraege.abgeschlossen` → `rechnungen`
- `mail-eingang.eingegangen` → `automation`
- `studio.freigegeben` → `inhalte`
- ohne Hörer in diesem Mandanten: `kalender.termin_angelegt`, `kalender.erinnerung`, `kontakt.angebot_angenommen`, `llm.missbrauch_verdacht`, `auftraege.zugewiesen`, `auftraege.engpass`, `mail-eingang.entwurf_erstellt`, `medien.hochgeladen`, `inhalte.seite_geaendert`, `rechnungen.erstellt`
- wird gehört, aber niemand sendet hier: `bestellung.bezahlt`

**Jobs**

- `kalender`: Erinnerungen (Cron)
- `kalender`: CalDAV-Sync
- `kontakt`: abgelaufene Anfragen löschen (täglich)
- `automation`: nächtlicher Bench: Kandidat gegen aktiv, nur auf Prüfset
- `auftraege`: Engpass-Prüfung (täglich)
- `mail-eingang`: IMAP abholen (Polling, Queue)
- `medien`: Varianten erzeugen (sharp, Queue)
- `rechnungen`: PDF erzeugen und mailen (Queue)

**Personendaten (Verarbeitungsverzeichnis-Auszug)**

- `kalender.termine`: teilnehmer, titel, ort (Vorschlag 12 Monate nach Termin)
- `kontakt.anfragen`: name, email, telefon, nachricht (Frist aus config (Vorschlag 12 Monate nach Abschluss))
- `kontakt.angebote`: name, email, adresse (Frist aus config)
- `llm.urteile_cache`: Text-Hash, kein Klartext (Vorschlag 30 Tage)
- `automation.laeufe`: Referenz-IDs, kein Klartext (Vorschlag 90 Tage)
- `automation.labels`: Text des Falls (Frist aus config)
- `auftraege.zuweisungen`: person_id, regel (Frist aus config)
- `auftraege.qualifikationen`: person_id, qualifikation (bis Austritt)
- `mail-eingang.received_mails`: absender, betreff, text (Frist aus config)
- `medien.medien`: besitzer_id, ggf. Personen auf Bildern (bis Löschung durch Besitzer)
- `rechnungen.rechnungen`: name, adresse, email (gesetzlich: nicht löschen, nur sperren)
- `studio.entwuerfe`: autor_id (Vorschlag 12 Monate)

**Graph** (durchgezogen = startet vorher, gestrichelt = Event)

```mermaid
graph LR
  llm --> automation
  automation --> auftraege
  kalender --> auftraege
  automation --> mail_eingang
  medien --> inhalte
  inhalte --> studio
  medien --> studio
  kontakt -. anfrage_eingegangen .-> automation
  automation -. eingestuft .-> auftraege
  automation -. aktion .-> mail_eingang
  automation -. aktion .-> kalender
  auftraege -. abgeschlossen .-> rechnungen
  mail_eingang -. eingegangen .-> automation
  studio -. freigegeben .-> inhalte
  web_kit
```
