# K13: Lastschutz, Altcha, Webhooks signieren

Beleg: Nachr. 41 (Kernel) · wartet auf: `k01`

Schutz für alle Module gleich.

## Inhalt

- Lastabwurf mit 503, Routenklassen als Schotten, Circuit-Breaker für externe Dienste.
- Rate-Limit in Postgres oder im Speicher (kein Redis).
- Altcha für öffentliche Formulare.
- Ausgehende Webhooks signieren, eingehende prüfen.

## PR-Schritte

1. Lastabwurf + Schotten
2. Altcha
3. Webhooks

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Überlast → 503 statt Timeout
- Webhook mit falscher Signatur → 400

## Snippets aus Reusable

- [`lastabwurf-503`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/lastabwurf-503)
- [`routenklassen-schotten`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/routenklassen-schotten)
- [`fehlerbremse-circuit-breaker`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/fehlerbremse-circuit-breaker)
- [`altcha-proof-of-work-einmalig`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/altcha-proof-of-work-einmalig)
- [`webhooks-signieren-und-pruefen`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/webhooks-signieren-und-pruefen)
- [`oeffentliches-formular-absichern`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/oeffentliches-formular-absichern)
