# Betrieb: `updates`

Beleg: Nachr. 43 (updates), Nachr. 45 (cosign, Diun, eigenes Skript)

Einmal fixen, an alle verteilen: Kanäle security/voll, Wellen, cosign-Signatur, Smoke-Test, automatischer Rollback.

Kein App-Modul, sondern Werkzeug außerhalb der App (Nachr. 41 „Betrieb“). Läuft unabhängig vom Kernel-Fortschritt.

## Schritte

1. CI testet gegen alle echten tenant.json (umbau-konzept CI-Matrix): **übernimmt k14** (Schritt 3 dort, gleiche Matrix). Kernel-`tenant.json` gibt es erst ab den Umstellungen u01–u04, Actions läuft zurzeit nicht.
2. ✓ Image signieren (#58, `bin/image-signieren.sh`; CI-Job, sobald es ein Kernel-Image gibt)
3. ✓ Wellen-Skript mit Smoke + Rollback (#56, `bin/update-welle.sh`)
4. ✓ Selbst gehostete: Lizenz-Key fragt Updates ab (#60, `update-server.ts`, `bin/update-selbst.sh`)

## Abnahme

- Unsigniertes Image wird abgelehnt
- Roter Smoke → altes Image zurück, Welle stoppt

## Snippets aus Reusable

- [`update-signiert-mit-rollback`](https://github.com/Saos-EBB/Reusable/tree/main/devops/compose-deploy/update-signiert-mit-rollback)
- [`neue-images-melden-diun`](https://github.com/Saos-EBB/Reusable/tree/main/devops/betrieb-monitoring/neue-images-melden-diun)
