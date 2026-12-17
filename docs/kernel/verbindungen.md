# Module und ihre Verbindungen

Erzeugt aus den Modul-Handoffs. `braucht` = muss aktiv sein und startet vorher. `nutzt` = optional. Events laufen nur über den Kernel, kein Modul importiert ein anderes.

## Übersicht

| Modul | Gruppe | Welle | braucht | nutzt | sendet | hört |
|---|---|---|---|---|---|---|
| [`inhalte`](module/inhalte.md) | Seite und Inhalt | 1 | – | `medien`, `bestellung`, `kontakt` | `inhalte.seite_geaendert` | `studio.freigegeben` |
| [`web-kit`](module/web-kit.md) | Seite und Inhalt | 1 | – | – | – | – |
| [`kontakt`](module/kontakt.md) | Seite und Inhalt | 1 | – | – | `kontakt.anfrage_eingegangen`, `kontakt.angebot_angenommen` | – |
| [`newsletter`](module/newsletter.md) | Seite und Inhalt | 1 | – | – | `newsletter.angemeldet` | – |
| [`katalog`](module/katalog.md) | Verkaufen | 2 | `medien` | – | `katalog.produkt_geaendert`, `katalog.bestand_niedrig` | `bestellung.aufgegeben`, `medien.hochgeladen`, `medien.geloescht`, `konto.geloescht` |
| [`bestellung`](module/bestellung.md) | Verkaufen | 3 | `katalog`, `zahlung` | – | `bestellung.aufgegeben`, `bestellung.bezahlt`, `bestellung.versendet`, `bestellung.storniert` | `zahlung.eingegangen`, `zahlung.erstattet` |
| [`zahlung`](module/zahlung.md) | Verkaufen | 1 | – | – | `zahlung.eingegangen`, `zahlung.fehlgeschlagen`, `zahlung.erstattet`, `zahlung.abo_geaendert` | `reklamation.erstattung_angefordert` |
| [`rechnungen`](module/rechnungen.md) | Verkaufen | 1 | – | – | `rechnungen.erstellt` | `bestellung.bezahlt`, `auftraege.abgeschlossen` |
| [`reklamation`](module/reklamation.md) | Verkaufen | 4 | `bestellung` | `medien` | `reklamation.eroeffnet`, `reklamation.erstattung_angefordert` | `zahlung.erstattet` |
| [`bewertungen`](module/bewertungen.md) | Verkaufen | 3 | `katalog`, `bestellung` | `moderation` | `bewertungen.eingegangen` | – |
| [`guthaben`](module/guthaben.md) | Verkaufen | 1 | – | `zahlung` | `guthaben.gebucht` | `zahlung.eingegangen` |
| [`profil`](module/profil.md) | Community | 1 | – | `medien`, `orte` | `profil.geaendert` | `konto.geloescht` |
| [`chat`](module/chat.md) | Community | 2 | `profil` | `moderation`, `medien` | `chat.nachricht_gesendet`, `chat.gemeldet` | `konto.geloescht`, `moderation.gesperrt`, `moderation.entsperrt`, `profil.geaendert`, `medien.hochgeladen`, `medien.geloescht` |
| [`benachrichtigungen`](module/benachrichtigungen.md) | Community | 1 | – | – | – | `chat.nachricht_gesendet`, `matching.treffer`, `support.antwort`, `board.antwort` |
| [`matching`](module/matching.md) | Community | 2 | `profil` | `orte` | `matching.treffer` | `konto.geloescht`, `moderation.gesperrt`, `moderation.entsperrt`, `profil.geaendert` |
| [`board`](module/board.md) | Community | 2 | `profil` | `moderation`, `orte` | `board.antwort`, `board.gemeldet` | `konto.geloescht`, `profil.geaendert`, `moderation.gesperrt`, `moderation.entsperrt` |
| [`orgs`](module/orgs.md) | Community | 1 | `profil` | – | `orgs.mitglied_hinzugefuegt` | `konto.geloescht`, `profil.geaendert` |
| [`moderation`](module/moderation.md) | Community | 1 | – | – | `moderation.gesperrt` | `chat.gemeldet`, `board.gemeldet` |
| [`support`](module/support.md) | Community | 1 | – | – | `support.antwort` | `konto.geloescht` |
| [`orte`](module/orte.md) | Community | 1 | – | – | – | – |
| [`spiele`](module/spiele.md) | Community | 2 | `profil`, `guthaben` | – | `spiele.badge_verliehen`, `spiele.beef_angefragt`, `spiele.beef_angenommen`, `spiele.beef_beendet` | `konto.geloescht`, `profil.geaendert` |
| [`medien`](module/medien.md) | Arbeit und Automatisierung | 1 | – | – | `medien.hochgeladen` | `konto.geloescht` |
| [`llm`](module/llm.md) | Arbeit und Automatisierung | 1 | – | – | `llm.missbrauch_verdacht` | – |
| [`automation`](module/automation.md) | Arbeit und Automatisierung | 2 | `llm` | `kontakt` | `automation.eingestuft`, `automation.aktion` | `kontakt.anfrage_eingegangen` |
| [`mail-eingang`](module/mail-eingang.md) | Arbeit und Automatisierung | 3 | `automation` | – | `mail-eingang.eingegangen`, `mail-eingang.entwurf_erstellt` | `automation.aktion` |
| [`kalender`](module/kalender.md) | Arbeit und Automatisierung | 1 | – | – | `kalender.termin_angelegt`, `kalender.erinnerung` | `automation.aktion` |
| [`termine`](module/termine.md) | Arbeit und Automatisierung | 1 | – | – | – | – |
| [`auftraege`](module/auftraege.md) | Arbeit und Automatisierung | 3 | `automation` | `kalender` | `auftraege.zugewiesen`, `auftraege.abgeschlossen`, `auftraege.engpass` | `konto.geloescht` |
| [`mitglieder`](module/mitglieder.md) | Arbeit und Automatisierung | 2 | `rechnungen` | – | – | – |
| [`suche`](module/suche.md) | Arbeit und Automatisierung | 1 | – | – | – | `katalog.produkt_geaendert`, `inhalte.seite_geaendert`, `board.antwort` |
| [`studio`](module/studio.md) | Owner | 2 | `inhalte` | `medien` | `studio.freigegeben` | – |

Welle = Bauwelle: Welle 1 braucht nur den Kernel, Welle 2 braucht ein Modul aus Welle 1 usw.

## Abhängigkeiten (braucht durchgezogen, nutzt gepunktet)

```mermaid
graph LR
  kernel((Kernel))
  subgraph Seite_und_Inhalt["Seite und Inhalt"]
    inhalte[inhalte]
    web_kit[web-kit]
    kontakt[kontakt]
    newsletter[newsletter]
  end
  subgraph Verkaufen["Verkaufen"]
    katalog[katalog]
    bestellung[bestellung]
    zahlung[zahlung]
    rechnungen[rechnungen]
    reklamation[reklamation]
    bewertungen[bewertungen]
    guthaben[guthaben]
  end
  subgraph Community["Community"]
    profil[profil]
    chat[chat]
    benachrichtigungen[benachrichtigungen]
    matching[matching]
    board[board]
    orgs[orgs]
    moderation[moderation]
    support[support]
    orte[orte]
    spiele[spiele]
  end
  subgraph Arbeit_und_Automatisierung["Arbeit und Automatisierung"]
    medien[medien]
    llm[llm]
    automation[automation]
    mail_eingang[mail-eingang]
    kalender[kalender]
    auftraege[auftraege]
    suche[suche]
  end
  subgraph Owner["Owner"]
    studio[studio]
  end
  medien -.-> inhalte
  medien --> katalog
  katalog --> bestellung
  zahlung --> bestellung
  bestellung --> reklamation
  medien -.-> reklamation
  katalog --> bewertungen
  bestellung --> bewertungen
  moderation -.-> bewertungen
  zahlung -.-> guthaben
  medien -.-> profil
  orte -.-> profil
  profil --> chat
  moderation -.-> chat
  medien -.-> chat
  profil --> matching
  orte -.-> matching
  profil --> board
  moderation -.-> board
  orte -.-> board
  profil --> orgs
  profil --> spiele
  guthaben --> spiele
  llm --> automation
  automation --> mail_eingang
  automation --> auftraege
  kalender -.-> auftraege
  inhalte --> studio
  medien -.-> studio
```

## Event-Fluss

| Event | sendet | hören |
|---|---|---|
| `konto.angelegt` | Kernel (k05) | – |
| `konto.geloescht` | Kernel (k05) | `profil`, `chat`, `matching`, `board`, `orgs`, `support`, `spiele`, `medien`, `katalog` |
| `inhalte.seite_geaendert` | `inhalte` | `suche` |
| `kontakt.anfrage_eingegangen` | `kontakt` | `automation` |
| `kontakt.angebot_angenommen` | `kontakt` | – |
| `newsletter.angemeldet` | `newsletter` | – |
| `katalog.produkt_geaendert` | `katalog` | `suche` |
| `katalog.bestand_niedrig` | `katalog` | – |
| `bestellung.aufgegeben` | `bestellung` | `katalog` |
| `bestellung.bezahlt` | `bestellung` | `rechnungen` |
| `bestellung.versendet` | `bestellung` | – |
| `bestellung.storniert` | `bestellung` | – |
| `zahlung.eingegangen` | `zahlung` | `bestellung`, `guthaben` |
| `zahlung.fehlgeschlagen` | `zahlung` | – |
| `zahlung.erstattet` | `zahlung` | `bestellung`, `reklamation` |
| `zahlung.abo_geaendert` | `zahlung` | – |
| `rechnungen.erstellt` | `rechnungen` | – |
| `reklamation.eroeffnet` | `reklamation` | – |
| `reklamation.erstattung_angefordert` | `reklamation` | `zahlung` |
| `bewertungen.eingegangen` | `bewertungen` | – (Freigabe läuft in `bewertungen` selbst, eine Meldung braucht einen Melder) |
| `guthaben.gebucht` | `guthaben` | – |
| `profil.geaendert` | `profil` | `chat`, `orgs`, `spiele`, `matching` |
| `chat.nachricht_gesendet` | `chat` | `benachrichtigungen` |
| `chat.gemeldet` | `chat` | `moderation` |
| `matching.treffer` (je Person ein Event) | `matching` | `benachrichtigungen` |
| `board.antwort` | `board` | `benachrichtigungen`, `suche` |
| `board.gemeldet` | `board` | `moderation` |
| `orgs.mitglied_hinzugefuegt` | `orgs` | – |
| `moderation.gesperrt` | `moderation` | `chat`, `matching` |
| `moderation.entsperrt` | `moderation` | `matching` |
| `support.antwort` | `support` | `benachrichtigungen` |
| `spiele.badge_verliehen` | `spiele` | – |
| `spiele.beef_angefragt` | `spiele` | – |
| `spiele.beef_angenommen` | `spiele` | – |
| `spiele.beef_beendet` | `spiele` | – |
| `medien.hochgeladen` | `medien` | `profil`, `katalog`, `chat` |
| `llm.missbrauch_verdacht` | `llm` | – |
| `automation.eingestuft` | `automation` | – (`auftraege` ruft den Port `automation.ausloesen`, das Event trägt keinen Text) |
| `automation.aktion` | `automation` | `mail-eingang`, `kalender` |
| `mail-eingang.eingegangen` | `mail-eingang` | – (der Text kommt über den Port `automation.ausloesen`) |
| `mail-eingang.entwurf_erstellt` | `mail-eingang` | – |
| `kalender.termin_angelegt` | `kalender` | – |
| `kalender.erinnerung` | `kalender` | – |
| `auftraege.zugewiesen` | `auftraege` | – |
| `auftraege.abgeschlossen` | `auftraege` | `rechnungen` |
| `auftraege.engpass` | `auftraege` | – |
| `studio.freigegeben` | `studio` | `inhalte` |

## Ports (synchron)

Wo ein Modul sofort eine Antwort braucht, reicht ein Event nicht. Dafür bietet ein Modul einen Port an, der Kernel reicht ihn durch (`ctx.ports.<modul>.<name>`), ohne Import. Gebaut ist der Mechanismus (AP), `upload.lesen`, `rechnungen.offen_anlegen` (A4r, Nutzer: `mitglieder`), `orte.im_umkreis` (N-orte), `guthaben.abbuchen` und `guthaben.gutschreiben` (Nutzer: `spiele`), `llm.einstufen`, `llm.erzeugen`, `kontakt.anfrage_lesen`, `automation.ausloesen` und `automation.korrigieren` (Nutzer: `automation`, `auftraege`, `mail-eingang`); bisher in den Handoffs genannt:

- `guthaben.abbuchen` (gebaut, mit `guthaben.gutschreiben`)
- `kalender.verfuegbar` (gebaut, F-kalender; Nutzer: `auftraege`)
- `katalog.preis` (gebaut, siehe unten)
- `bestellung.kauf_pruefen` (gebaut, Vertrag von `bewertungen`, siehe unten; Nutzer: `bewertungen`)
- `llm.einstufen` (gebaut, mit `llm.erzeugen`; Nutzer: `automation`)
- `moderation.gruende` (gebaut, Nutzer: `board`)
- `moderation.text_pruefen` (gebaut, Nutzer: `bewertungen`; Wortliste `null` = nie ein Treffer)
- `orte.im_umkreis` (gebaut: Eingabe `{ punkt: { ortId } | { lat, lng }, km, max }`, Ausgabe `[{ ortId, name, entfernung }]` nur in Stufen)
- `profil.snapshot`
- `<quelle>.suchindex` (Quellen für `suche`: Seiten, später Produkte und Beiträge; gebaut für `inhalte`, Vertrag in `module/suche/AGENTS.md`)
- `zahlung.starten` (gebaut, N-bestellung: Eingabe `{ betragCent, waehrung, referenz }`, Ausgabe `{ id, url }`, Fehler `code = "zahlung.waehrung"`; Nutzer: `bestellung`)

### Verträge, die `katalog` festlegt

- Event `bestellung.aufgegeben` (Hörer `katalog`, bucht den Bestand ab): `{ id: uuid, positionen: [{ produktId: uuid, variantenId: uuid | null, menge: int ≥ 1 }] }`, `id` = Bestellung (macht die Zustellung idempotent). `bestellung` muss es genau so senden; weitere Felder werden ignoriert. Gebaut (N-bestellung): `bestellung` sendet es beim Zahlungseingang (nicht beim Checkout), weil `katalog` bei `storniert` nicht zurückbucht.
- Event `bestellung.bezahlt` (Hörer `rechnungen`): Vertrag `BestellungBezahlt` aus `module/rechnungen`; gebaut: Rabatt anteilig auf die Positionen verteilt (Position mit nicht teilbarem Anteil in zwei Zeilen), Versand als eigene Position `Versand: <Name>` mit dem Steuersatz der Versandart, `datum` = Zahlungstag in Wiener Zeit, `Σ Zeilen = gesamt_cent`.
- Port `katalog.preis` (statt `katalog.preis(variantenId)` mit einer Liste, damit der Checkout eine Abfrage macht): Eingabe `{ positionen: [{ produktId, variantenId | null }] }` (1–100, `strict`: ein mitgeschickter Preis ist ein Fehler), Ausgabe `{ waehrung, positionen: [{ produktId, variantenId, sku, titel, variantenLabel, preisCent, steuersatz, bestand, lieferbar, pfandCent }] }` (`pfandCent`: Pfand je Stück oder `null`, seit U-s2). Eine Position, die nicht kaufbar ist (unbekannt, inaktiv, Variante fehlt oder gehört zu einem anderen Produkt), wirft einen Fehler mit `code: "katalog.nicht_verfuegbar"` und `index`. Solange `waehrung` oder `steuersaetze` in der Config fehlen, wirft der Port. Mit `kleinunternehmerHinweis` (U-s3b) entfällt `steuersaetze`, `steuersatz` ist dann für jede Position 0 (auch bei Altprodukten) und `bestellung.bezahlt` trägt nur Satz 0.

### Verträge, die `bewertungen` festlegt

- Port `bestellung.kauf_pruefen` (gebaut in `module/bestellung`). Eingabe `{ produktId: uuid, kaeufer: { konto: uuid } | { token: string } }` (`strict`, `token` = Gast-Link-Token von `bestellung`, 1–200 Zeichen), Ausgabe `{ bestellungId: uuid | null }`: die jüngste Bestellung des Käufers mit diesem Produkt, die bezahlt und nicht ganz storniert oder erstattet ist (S3 `SHOP_BOUGHT_STATUSES`: `approved`, `fulfilled`, `partially_refunded`; in `bestellung`: Status `bezahlt` oder `versendet`, auch teilweise erstattet, nicht gesperrt), sonst `null`. Ein unbekanntes, falsches oder abgelaufenes Token ist `null`, kein Fehler. Der Port prüft keine Nutzerrechte; `bewertungen` gibt für `konto` nur die ID der eigenen Sitzung weiter.
- Das Event `bestellung.aufgegeben` taugt dafür nicht (kein Käufer, kein Token; ein Gast-Token gehört nicht in ein Event), darum ein Port statt eines Snapshots.
- Port `moderation.text_pruefen` (`{ text ≤ 5000 }` → `{ treffer: boolean }`, gebaut in `moderation`): `bewertungen` ruft ihn nur, wenn `moderation` aktiv ist und ein Text da ist.

### Verträge, die `reklamation` festlegt

- Port `bestellung.fuer_reklamation` (gebaut in `module/bestellung`). Eingabe `{ token: string 1–200 } | { id: uuid }` (`strict`), Ausgabe `{ bestellung: { id, nutzerId | null, status, waehrung, gesamtCent, erstattetCent, bezahltAm | null, versendetAm | null, name | null, email | null, zahlungReferenz } | null }` (Zeiten ISO). `token` = Bestell-Link-Token (nur `bestellung` kann es prüfen), `id` für die Admin-Route. Falsches, manipuliertes, abgelaufenes oder unbekanntes Token und gesperrte Bestellungen sind `bestellung: null`, kein Fehler. `zahlungReferenz` = `bestellung:<id>` (die Konvention gehört `bestellung`). Der Port prüft keine Nutzerrechte; ob reklamierbar, entscheidet `reklamation`.
- Event `reklamation.erstattung_angefordert` (Hörer `zahlung`): `{ referenz, betragCent, grund, schluessel }` wie `ErstattungAngefordert` aus `module/zahlung`; `schluessel` = Fall-ID, `grund` = `Reklamation <fallId>` (fester Text, kein Freitext).

## Ergänzung U-s2: `bestellung.bloecke_pruefen`

Port von `bestellung` an `inhalte` (Seiten-Blöcke fremder Module): Eingabe `{ bloecke: [{ typ, daten }] }` (höchstens 200), Ausgabe `{ ok: true }` oder `{ ok: false, fehler: [{ pfad, meldung }] }`. Prüft nur Typen des eigenen Moduls (`bestellung.kaufen`, `bestellung.zubehoer`), andere Typen sind ein Fehler am Pfad `<index>.typ`. `inhalte` ruft ihn über `nutzt: ["bestellung"]` auf; ist `bestellung` nicht aktiv, lehnt `inhalte` die Blöcke selbst ab.

## Ergänzung U-s3: `kontakt.bloecke_pruefen`

Port von `kontakt` an `inhalte`, gleiche Form wie `bestellung.bloecke_pruefen`. Prüft `kontakt.formular` mit den optionalen Beschriftungen `titel`, `platzhalter`, `knopf` (`strict`); andere Typen sind ein Fehler am Pfad `<index>.typ`. `inhalte` ruft ihn über `nutzt: ["kontakt"]` auf; damit kann das Formular auf jeder `inhalte`-Seite stehen, wenn `kontakt.formular` in `fremdeBloecke` steht. Nicht gebaut: `bloecke_pruefen` für `newsletter` und `bewertungen` (der Anmeldeblock hängt der Export weiter ans Ende der Startseite, die Bewertungen hat die App-Seite `/bewertungen/:produktId`).
