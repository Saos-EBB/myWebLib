# @mylib/modul-newsletter

Newsletter mit Double Opt-in, Abmelden mit einem Klick. Handoff: `docs/kernel/module/newsletter.md`. Stand: Schritt 1.

- `POST /api/newsletter/anmelden { email }` (öffentlich, Altcha, 5/10 min je Adresse): immer `202 { ok: true }`, auch wenn schon abonniert. Neue oder wartende Adresse bekommt Mail `bestaetigen` (Layout k10/2), höchstens alle 10 Minuten (`ERNEUT_NACH_MINUTEN`), sonst ließe sich jemand per Formular zumüllen.
- `GET /api/newsletter/bestaetigen/:token` (Link aus der Mail): einmal gültig, `bestaetigenStunden` (72) lang. Antwortet mit kleiner HTML-Seite (200 bestätigt, 400 kaputt, 410 abgelaufen/benutzt). Sendet `newsletter.angemeldet { id }`.
- `POST /api/newsletter/abmelden/:token` (RFC 8058, `roh`): Body muss `List-Unsubscribe=One-Click` enthalten, Formular-Kodierung; löscht die Zeile sofort, unbekannt/wiederholt = 200.
- Tokens: Bestätigung nur als SHA-256 in der DB; Abmelde-Token im Klartext (steht in jeder Ausgabe, kann nur abmelden).
- Config: `basisUrl` (Pflicht, https oder http://localhost; Links in Mails), `bestaetigenStunden`.
- Personendaten: `abonnenten` (email, bestaetigt_am). Export/Löschen über `nutzer_id` (wer angemeldet abonniert hat), sonst Abmelde-Link. Bestätigungszeitpunkt = Nachweis der Einwilligung, weg mit der Abmeldung.
- Tests: `npm test -w module/newsletter` (mit `KERNEL_TEST_PG`).

Noch nicht: Ausgaben + Versand-Job in Stapeln mit `List-Unsubscribe`/`List-Unsubscribe-Post`-Header (Schritt 2, braucht Header in `ctx.mail`), Abmelde-Seite für Menschen (GET), Aufräumen nie bestätigter Adressen, IP-Hash als Nachweis, Anmelde-Block im Frontend.
