# @mylib/modul-virenscan

Virenscan über clamd (Zusatzmodul A2v). Handoff: `docs/kernel/module/virenscan.md`. Status `live`, `bedarf` gemessen (Fake-clamd; der RAM von clamd selbst ist externer Dienst und nicht enthalten).

- Nur der Port `pruefe` (`{ id, bytes }` → `{ ergebnis, signatur? }`), keine Routen, keine Tabellen. Die Prüfung läuft in `src/index.ts` über `clamscan` 2.4.0 (MIT, `clamdscan.socket`, `bypassTest`, `localFallback: false`, `clamscan.active: false`: es wird kein Binary gestartet).
- Jede Abweichung (Socket weg, Timeout, unklare Antwort, `isInfected: null`) ergibt `fehler`, nie `sauber`.
- `infiziert`/`fehler`: Mail `fund`/`scan-fehler` an `meldenAn` (nur ID und Grund; Schlüssel `<aktion>-<id>`, also höchstens eine je Datei) und Audit `infiziert`/`scan_fehler` in einer tx.
- Config (`tenant.module.virenscan`): `socket`, `meldenAn` (beide Pflicht), `timeoutMs` (30 000).
- Kein Import aus anderen Modulen. `src/fake-clamd.test-hilfe.ts` ist nur für Tests und wird vom Produktivcode nicht importiert (landet beim Build trotzdem in `dist`).
- Tests: `npm test -w module/virenscan` (Fake-clamd, DB mit `KERNEL_TEST_PG`), echter clamd mit `CLAMD_SOCKET`.
- `smoke`: scannt harmlose Bytes über denselben Weg wie `pruefe` (ohne Mail, ohne Audit); alles außer `sauber` → Fehler „clamd nicht bereit“ (ohne Socket-Pfad). Kein EICAR im Produktivcode. Der Kernel begrenzt auf 10 s.
- Fake-clamd hat `modus` (`normal`/`stumm`/`unklar`) für Zeitüberschreitung und unklare Antwort.
