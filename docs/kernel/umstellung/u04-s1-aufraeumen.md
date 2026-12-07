# U04: S1 und alte Skelette löschen

Beleg: umbau-konzept „Reihenfolge“ 4 (S1 = Static Export) und 6 · wartet auf: alle Kernel-Teile, f01, f02 und die Module `inhalte`, `web-kit`

S1 = Kernel mit inhalte + web-kit als Static Export. Alte Skelette erst löschen, wenn alle Beispielkunden auf dem Kernel grün sind.

## Schritte

1. `clients/<slug>/tenant.json` mit `module` und Config anlegen, Daten aus `client.json` übernehmen.
2. Daten migrieren (Skript pro Modul, alt → neues Schema), gegen Kopie der Demo-Daten testen.
3. Frontend auf f01/f02 umstellen.
4. Smoke gegen den neuen Stack grün, alter Stack parallel bis Abnahme.
5. Alten Code löschen, dazu `packages/mail` (abgelöst durch `ctx.mail`, k10) samt Eintrag in `build:packages`.

## Abnahme

- Smoke grün für jeden betroffenen Mandanten
- Ablaufplan (k03) des Mandanten im PR
