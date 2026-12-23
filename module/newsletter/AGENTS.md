# @mylib/modul-newsletter

Newsletter mit Double Opt-in, Abmelden mit einem Klick. Handoff: `docs/kernel/module/newsletter.md`. Stand: Schritt 1 und 2.

- `POST /api/newsletter/anmelden { email }` (öffentlich, Altcha, gedrosselt je Adresse): immer `202 { ok: true }`, auch wenn schon abonniert. Neue oder wartende Adresse bekommt Mail `bestaetigen` (Layout k10/2), höchstens alle 10 Minuten (`ERNEUT_NACH_MINUTEN`), sonst ließe sich jemand per Formular zumüllen.
- `GET /api/newsletter/bestaetigen/:token` (Link aus der Mail) zeigt nur eine Seite mit Knopf; erst `POST` (Formular `bestaetigen=ja`, `roh`) bestätigt, weil Mail-Scanner Links vorab öffnen. Einmal gültig, `bestaetigenStunden` (72). HTML-Antworten: 200, 400 kaputt, 410 abgelaufen/benutzt. Sendet `newsletter.angemeldet { id }`.
- `GET /api/newsletter/abmelden/:token`: Seite mit Knopf, der denselben POST schickt wie ein Mail-Programm.
- Admin (`newsletter.senden`): `GET /api/newsletter/abonnenten`, `GET /api/newsletter/ausgaben`, `POST /api/newsletter/ausgaben { betreff, text }` → Audit `ausgabe_angelegt`, Job `versand` (policy short, Schlüssel = Ausgabe).
- Versand (`versende()`): bestätigte Abonnenten in Stapeln (`config.stapel`, 200) je tx, Mail `ausgabe` mit Schlüssel `ausgabe-<id>-<abonnent>` (doppelter Job = keine doppelte Mail), Header `List-Unsubscribe` + `List-Unsubscribe-Post` (Kernel k10, #126). Danach `versendet`/`empfaenger` an der Ausgabe.
- `POST /api/newsletter/abmelden/:token` (RFC 8058, `roh`): Body muss `List-Unsubscribe=One-Click` enthalten, Formular-Kodierung; löscht die Zeile sofort, unbekannt/wiederholt = 200.
- Tokens: Bestätigung nur als SHA-256 in der DB; Abmelde-Token im Klartext (steht in jeder Ausgabe, kann nur abmelden).
- Config: `basisUrl` (Pflicht, https oder http://localhost; Links in Mails), `bestaetigenStunden`.
- Personendaten: `abonnenten` (email, bestaetigt_am). Export/Löschen über `nutzer_id` (wer angemeldet abonniert hat), sonst Abmelde-Link. Bestätigungszeitpunkt = Nachweis der Einwilligung, weg mit der Abmeldung.
- Tests: `npm test -w module/newsletter` (mit `KERNEL_TEST_PG`).

UI (U-s2): Block `newsletter.anmelden` (`ui/bloecke.tsx`, Altcha-Löser aus `@mylib/web`, die App hängt ihn ans Seitenende) und `/admin/newsletter` (`ui/admin.tsx`, Abonnenten und Ausgaben nur lesen, Recht `newsletter.senden`). Ausgaben anlegen geht nur per API.

Noch nicht: Ausgaben in der Verwaltung verfassen, Aufräumen nie bestätigter Adressen, IP-Hash als Nachweis.
