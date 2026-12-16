# @mylib/modul-moderation

Meldungen, Strikes, Sperren, Wortfilter. Handoff: `docs/kernel/module/moderation.md`.

Stand: Schritt 1 (Meldungen), Schritt 2 (Sperren, Auto-Sperre). Schritt 3 (Wortfilter als Port) gebaut. Offen: Strikes, Admin-Seiten.

- Routen: `GET /api/moderation/gruende` (öffentlich), `POST /api/moderation/meldung` (Sitzung nötig; sich selbst 400, unbekannter Grund 400, doppelt offen = 202 ohne neue Zeile, über `meldungenProTag` 429), `GET /api/moderation/meldungen?status&gemeldet&vor` und `POST /api/moderation/meldungen/:id/abschliessen` (Recht `moderation.bearbeiten`).
- Config: `gruende` (Standard aus S4 ReportReason), `meldungenProTag` (20).
- Aufbewahrung 365 Tage, Job `alte-meldungen-loeschen` (03:23). `konto.geloescht` und `loeschen` entfernen Meldungen von und über die Person.
- Export: eigene Meldungen ganz, Meldungen über die Person ohne Melder und Text.
- Hört `chat.gemeldet`: legt eine Meldung mit `quelle = chat`, `inhalt_id = nachrichtId` und der Notiz der Meldenden als Text an (gleiche Logik wie die Route: Tagesgrenze je Melder, doppelt offen = eine Zeile, Auto-Sperre). Über der Tagesgrenze wird die Meldung verworfen, nicht wiederholt. Einmal erledigt und danach erneut zugestellt legt eine neue offene Meldung an (Zustellung mindestens einmal). `bewertungen.eingegangen` noch nicht: die Event-Schemas legen die Sender-Module fest.
- Hört `board.gemeldet` (Schema legt `board` fest): legt eine Meldung mit `quelle = 'board'`, `inhalt_id = antwortId ?? beitragId` an, mit denselben Regeln wie die Route (`melden`: Tagesgrenze, Dublette, Auto-Sperre). Unbekannter Grund, sich selbst und Tagesgrenze werden still verworfen, kein Fehler.
- Port `moderation.gruende` (`{}` → `{ gruende }`): Module, die melden lassen (board), holen die Gründe und erfahren so, dass moderation aktiv ist. Prüft keine Rechte.
- Port `moderation.text_pruefen` (`{ text ≤ 5000 }` → `{ treffer }`, `strict`): Module mit Nutzertext (bewertungen) lassen prüfen. Config `wortliste: string[] | null`, Standard `null` = nie ein Treffer (die Liste legt Saos fest, es gibt keine eingebaute). Normalisiert Kleinschreibung, Akzente, Leetspeak (`$p4m`, `bétrüg`) und zusammengezogene Einzelbuchstaben (`s p a m`), vergleicht ganze Wörter (kein Teilstring), meldet nie das Wort. Code: `src/wortfilter.ts`, eigene Umsetzung (Idee aus S4 `profanity.service.ts`, kein leo-profanity). Prüft keine Rechte.
- Sperren (`moderation.sperren`) sperren nicht das Konto, sondern gehen als `moderation.gesperrt { id, bis, automatisch }` an andere Module; `bis = null` heißt bis aufgehoben. Läuft `bis` ab, kommt kein Event: Hörer prüfen `bis` selbst. Aufheben sendet `moderation.entsperrt { id }`. Login sperrt weiter nur `konto` (Admin).
- `POST /api/moderation/sperre { userId, grund, stunden? }` ersetzt eine laufende Sperre, `POST /api/moderation/sperre/:userId/aufheben { grund }`, `GET /api/moderation/sperren` (aktive). Sich selbst sperren 400.
- Audit (k07, `ctx.audit.log` in derselben tx): `meldung_erledigt`/`meldung_verworfen`, `gesperrt` (Grund, `details.bis`, `details.automatisch`; bei der Auto-Sperre ist der Akteur die meldende Person), `entsperrt` (Grund).
- Auto-Sperre (`config.autoSperre = { schwelle, stunden=72 }`, ohne Angabe aus): bei einer neuen Meldung, wenn verschiedene Melder mit offener Meldung ≥ schwelle und keine Sperre läuft; in derselben Transaktion, Advisory-Lock je Person. Kein Job nötig. Grenze: Alter/Bestätigung der Melder-Konten und Rolle der gemeldeten Person (Owner) kann das Modul nicht sehen (liegt in `konto`).

## UI (U-s4)
- `ui/admin.tsx` (Recht `moderation.bearbeiten`): `/admin/moderation` (offene Meldungen mit Grund, Text, Quelle, Zahl offener Meldungen gegen dieselbe Person, Link auf Brett-Inhalte; „Erledigt“/„Verwerfen“ mit Notiz) und `/admin/moderation/sperren` (aktive Sperren, aufheben mit Grund, Person per Nutzer-ID sperren, Stunden leer = bis zur Aufhebung).
- `css/moderation.css`, nur Tokens. Das Melden selbst bauen die Module mit Inhalt (board, chat).
- Nicht gebaut: Suche/Filter nach Person oder Status, abgeschlossene Meldungen ansehen, Namen statt Nutzer-ID (das Modul kennt keine Namen), Strikes.
