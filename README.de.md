[🇬🇧 English](README.md) · 🇩🇪 Deutsch

# myWebLib

Eine TypeScript-Bibliothek für Kundenseiten, Shops und kleine Web-Apps: ein kleiner Kernel, 35 steckbare Module, ein gemeinsamer Frontend-Baukasten und 9 fiktive Demo-Mandanten. Ein Mandant ist eine Datendatei, die Module auswählt und konfiguriert; der Kernel lädt, prüft, migriert und verdrahtet alles.

Built with Claude Code as a helper. I decide, review and test.

## Die vier Zeilen

- **Why:** Mein erster Ansatz war ein Skelett je Art von Seite (Produktseite, Shop, Community). Jedes hatte ein eigenes Backend, eine eigene Anmeldung und eigene Datenbank-Migrationen. Jeder Fix musste dreimal gemacht werden, und jeder neue Kunde hieß: Skelett kopieren und davon abweichen.
- **What I built:** Einen Kernel (`packages/kernel`) und 35 Module (`module/`). Ein Kunde ist ein Datenordner (`clients/<slug>/tenant.json` plus Inhalte und Rechtstexte). Der Kernel prüft die Modulbeschreibungen, ordnet sie nach Abhängigkeiten, migriert, hängt Routen ein, verbindet Events und Jobs, sammelt die Datenschutz-Angaben und führt Selbsttests aus. Ein Frontend-Baukasten (`packages/web`) rendert die Seiten.
- **The hard part:** Alle Mandanten von drei funktionierenden Skeletten (Shop, Produktseite, Community) auf einen Kernel umziehen und die Skelette danach löschen. Die Reihenfolge war fest: zuerst den Kernel fähig machen (Konto, DSGVO, Queue, Mail, Echtzeit, Theme), dann die Module in Abhängigkeits-Wellen bauen, dann die Mandanten gruppenweise umziehen und erst löschen, wenn alles grün war. Die Schlussbereinigung entfernte rund 165.000 Zeilen Skelett-Code in einer geprüften Änderung. (Die Skelette sind nicht Teil dieser öffentlichen Historie, deshalb ist diese Änderung hier nicht zu sehen.)
- **Next:** Weiter härten (das System wird regelmäßig intern geprüft), die kundenspezifischen Werte eintragen, die vom Inhaber kommen müssen (Preise, Fristen, Steuerhinweise bleiben bis dahin leer), und die Harness-Idee unten erkunden.

## Architektur

```mermaid
flowchart TD
  DB[(PostgreSQL<br/>eine Instanz je Mandant)]
  K[Kernel<br/>Loader, Konto, DSGVO, Events, Queue, Mail, Echtzeit, Theme]
  M1[Inhalts-Module]
  M2[Verkaufs-Module]
  M3[Community-Module]
  M4[Automatisierungs-Module]
  W[Frontend-Baukasten<br/>Tokens, Atome, Blöcke, Layouts]
  C[Mandant<br/>eine Datendatei + Inhalte]
  DB --> K
  K --> M1
  K --> M2
  K --> M3
  K --> M4
  M1 --> W
  M2 --> W
  M3 --> W
  M4 --> W
  C -. wählt und konfiguriert .-> K
```

- **Datenbank:** PostgreSQL. Jedes Modul hat ein eigenes Schema und eine eigene Datenbank-Rolle, mit versionierten Migrationen. Queue und Cron liegen auch in Postgres, also kein zusätzlicher Dienst wie Redis.
- **Module (35):** Inhalt (Seiten, Medien, Uploads, Virenscan, Web-Kit, Studio, Suche), Kontakt (Formulare, Newsletter, Support, Benachrichtigungen, Chat, Mail-Eingang), Geld (Zahlung, Rechnungen, Guthaben, Mitglieder, Belege), Shop (Katalog, Bestellung, Bewertungen, Reklamation), Termine und Arbeit (Buchung, Kalender, Aufträge), Community (Profile, Moderation, Schwarzes Brett, Matching, Organisationen, Orte, Spiele) und Automatisierung (lokale Sprachmodelle, Wissensbasis, Einstufen mit Feedback-Schleife).
- **Frontend-Baukasten:** Tokens, Atome, Blöcke, Layouts, Seiten. Komponenten lesen nur Design-Tokens, ein neuer Look berührt also keine Logik.
- **Mandant:** eine Datendatei plus Inhalte. Er wählt eine von drei Auslieferungen: statisch (nur Inhalt), Kernel (Inhalt plus Module) oder App (nur Module).

## Der Modulvertrag

Jedes Modul beantwortet drei Fragen, bevor der Kernel es lädt: was es braucht (andere Module, Konfiguration, Secrets), was es mitbringt (Routen, Migrationen, UI-Seiten und -Blöcke, Events, Rechte, Jobs) und welche Regeln es einhält (welche Personendaten es speichert und wozu, wie es sie exportiert und löscht, dazu ein Selbsttest). Zwei Regeln erzwingen Tests: Kein Modul importiert ein anderes (sie sprechen über Events, Ports und Snapshots), und ein Modul ohne Angabe zur Datenverarbeitung lädt nicht.

Events tragen nur Kennungen, nie Text, und werden nach dem Datenbank-Commit zugestellt. Aus den Datenschutz-Angaben erzeugt der Kernel das Verarbeitungsverzeichnis, den Datenexport für eine Person und die Löschung oder Pseudonymisierung für eine Person.

## Lessons learned

- Den Vertrag früh streng machen. Der spätere Tempogewinn kam großteils von einem Loader, der schlechte Module ablehnt.
- Events nur mit Kennungen verhindern Zyklen und halten Tests ehrlich. Tests, die ein Event auslösen, müssen darauf warten, sonst landet es im nächsten Test.
- Eine Datenbank-Instanz pro Kunde ist leichter zu durchdenken als eine Mandanten-Spalte in jeder Tabelle.
- Geschäftswerte nie erfinden. Ungesetzt bleibt ungesetzt, und die Funktion verweigert den Dienst, bis der Inhaber den Wert setzt.
- Erst löschen, wenn alles grün ist, und dann in einem geprüften Schritt.

## Leistung (Lasttests)

Eigene Messungen auf einem Laptop (15 W, 12 Kerne), realistischer Mix, derselbe Lastgenerator für alle Versionen, Anfragen pro Sekunde. Das sind keine Produktionszahlen.

| | Version | req/s |
|---|---|---|
| Vorher | Shop-Original | 600 |
| Vorher | TypeScript-Version | 400 (ihr Shop-Teil: 1.400) |
| Vorher | Python-Version | 200 |
| Vorher | Java-Version | 100 |
| Vorher | Kernel direkt nach dem Umbau, vor den Performance-Fixes | Board 400, Matching 600, Shop nicht messbar (Drossel) |
| Nachher | Shop, realistischer Mix | 10.000 (9.925 und 9.950 in zwei Läufen, unter 1 % Fehler, p95 unter 500 ms) |
| Nachher | Jeder einzelne Endpunkt von Shop, Board und Matching | mindestens 2.500 in zwei Läufen, außer „Nachricht senden“ |
| Nachher | „Nachricht senden“ | etwa 2.000 bis 2.160 (Grenze des Laptops beim Schreiben / WAL) |

Die Nachher-Werte sind vom 23.12.2026, nach dem Umbau und einer Optimierungsschleife. Login ist bewusst ausgenommen: Das Passwort-Hashing (scrypt) ist absichtlich teuer und bleibt deshalb langsam.

## Ausprobieren

```sh
npm ci
npm test          # baut packages/ und führt alle Tests aus; Datenbank-Tests nur mit KERNEL_TEST_PG
```

Einen Mandanten mit Datenbank starten: [docs/starten.md](docs/starten.md), Übersicht: [docs/overview.md](docs/overview.md). Docs und Code-Kommentare sind auf Deutsch.

## Nicht in diesem Repo

Interne Planungsnotizen, die alten Skelette, meine eigenen Seed-Daten und die Berichte interner Sicherheitsprüfungen sind nicht öffentlich. Kommentare mit `s2-product/…`, `s3-shop/…` oder `s4-community/…` zeigen auf diese alten Skelette. Die Historie hat rund 280 Commits seit dem 19. November 2026.

## Harness-Idee (Ausblick)

Weil der Vertrag maschinenprüfbar ist, kann ein Coding-Agent ein Modul oder einen Mandanten ergänzen und bekommt sofort objektives Feedback (Typen, Tests, Selbsttests, Lizenzprüfung). Ein Agenten-Harness darauf käme einer kleinen Software-Factory nahe. Das ist eine Idee, die ich erkunde, kein fertiges Produkt.

## Lizenz

Alle Rechte vorbehalten, siehe [LICENSE](LICENSE). Der Code ist nur zum Lesen und Prüfen öffentlich; Nutzen, Kopieren, Ändern oder Weitergeben ist nicht erlaubt.
