# Modul `virenscan`

Gruppe: Arbeit und Automatisierung · Plan A2v (Zusatzmodul)

Prüft Dateien über einen laufenden clamd und meldet Funde und Scan-Fehler an den Admin. Nur buchen, wenn PDFs oder Office-Dateien an Mitarbeiter weitergehen. Umsetzung: `module/virenscan/AGENTS.md`.

## Abhängigkeiten

- braucht: –
- Kernel-Dienste: `ctx.db`, `ctx.mail`, `ctx.audit`
- wird genutzt von: `upload` (`nutzt: ["virenscan"]`) über den Port `pruefe`, kein Import zwischen Modulen

## Bringt mit

**Config (zod):** `socket` (Pfad zum clamd-Unix-Socket, Pflicht), `meldenAn` (Admin-Adresse, Pflicht, legt der Betreiber fest), `timeoutMs` (30 000)

**Port `pruefe`:** `{ id: uuid, bytes: Buffer }` → `{ ergebnis: "sauber" | "infiziert" | "fehler", signatur? }`. clamd nicht erreichbar, Zeitüberschreitung oder unklare Antwort → `fehler`, nie `sauber`. Bei `infiziert` und `fehler`: Mail an `meldenAn` (nur ID und Grund, nie Dateiinhalt oder -name, höchstens eine Mail je Datei und Art) und Audit `infiziert` bzw. `scan_fehler` (Ziel = ID).

**Mails:** `fund`, `scan-fehler` · **Routen, Tabellen, Rechte:** keine

## Betrieb

ClamAV (GPLv2) wird nur als Dienst aufgerufen, nie mitgeliefert oder eingebunden. Das Modul spricht über den npm-Client `clamscan` 2.4.0 (MIT, ohne weitere Abhängigkeiten) das clamd-Protokoll (INSTREAM) per Unix-Socket; die Binaries `clamscan`/`clamdscan` werden nicht aufgerufen.

1. Paket `clamav-daemon` (Debian/Ubuntu) bzw. `clamav` installieren, nicht in der App.
2. `clamd.conf`:
   ```
   LocalSocket /run/clamav/clamd.ctl
   LocalSocketMode 660
   ConcurrentDatabaseReload no   # spart RAM beim Signatur-Update, kein zweiter Signatursatz im Speicher
   StreamMaxLength 25M            # mindestens maxDateiBytes aus der upload-Config
   ```
3. Signaturen: `freshclam` als Dienst (stündlich, Standard des Pakets). Ohne aktuelle Signaturen findet der Scan nichts, die Meldung kommt dann nicht.
4. Socket-Rechte: Der App-Prozess muss den Socket lesen und schreiben dürfen (Gruppe `clamav` zum App-Benutzer, Modus 660). Kein TCP, kein Zugriff von außen.
5. Dienst starten, in `tenant.json` unter `module.virenscan` `socket` und `meldenAn` setzen.

Das Ergebnis kommt erst, wenn clamd die Verbindung schließt (clamscan-Verhalten); bei Stille greift `timeoutMs` als Leerlauf-Grenze und die Prüfung gilt als `fehler`. Ein großer Scan darf also nicht länger als `timeoutMs` ohne Antwort bleiben: bei sehr großen Dateien `timeoutMs` erhöhen.

**Später buchen oder abbuchen:** siehe `docs/kernel/module/upload.md`, Abschnitt Virenscan (Altdateien ungescannt, `ungeprueft` bleibt gesperrt).

## Abhängige Pakete

`clamscan` 2.4.0 (MIT). ClamAV selbst: nicht Teil der Lieferung.

## Smoke

Der Smoke scannt ein paar harmlose Bytes über denselben Weg wie `pruefe` (ohne Mail, ohne Audit). Alles außer `sauber` ergibt rot („clamd nicht bereit“). So fällt ein Deploy ohne erreichbaren clamd auf, statt dass jede Datei still gesperrt bleibt.

## Offen

`bedarf` ist gemessen (Modul selbst, Fake-clamd). Der RAM von clamd (je nach Signaturen mehrere hundert MB) gehört zum externen Dienst und steht nicht im `bedarf`. Test gegen einen echten clamd: `CLAMD_SOCKET=/run/clamav/clamd.ctl npm test -w module/virenscan` (läuft nur beim Betreiber).
