# K05: Konto: Login, Setup, Rollen, Rechte, 2FA, Passkeys, Sessions

Beleg: Nachr. 41 (Kernel: Konto, #1), Nachr. 39 Punkt 4 (Kernel besitzt users) · wartet auf: `k01`, `k02`

Der Kernel besitzt `users`. Module speichern nur die ID oder einen Snapshot.

## Inhalt

- Session-Cookie (httpOnly) + DB-Eintrag, kein JWT (umbau-konzept: passport/jwt → Session-Cookie).
- Passwort mit `crypto.scrypt`, Login ohne Timing-Leck, Registrierung ohne Konto-Enumeration, HIBP-Prüfung.
- Erster Owner nur mit Setup-Token (`/setup`, ersetzt S4 core/setup).
- TOTP mit Backup-Codes, Passkeys (WebAuthn).
- Rollen sind Bündel von Rechten. Rechte kommen aus den Manifesten (`rechte`), der Kernel prüft sie an jeder Route.
- Events: `konto.angelegt`, `konto.geloescht`.
- Quelle: `skeletons/s4-community/backend/src/modules/core/auth`, `.../core/setup`, `skeletons/s2-product/api/src/passkeys.controller.ts`, `skeletons/s3-shop/backend/src/modules/auth`.

## PR-Schritte

1. users + Sessions + Login/Logout
2. Setup-Token + Rollen/Rechte
3. TOTP
4. Passkeys
5. Admin: Nutzer, Rollen

## Stand

Fertig: Schritt 1 #63, 2 #67, 3 #70, 4 #73, 5 im PR „Konto Schritt 5“. Gebaut als Kernel-Modul `konto` (`packages/kernel/src/konto`), Details in `packages/kernel/AGENTS.md`. Offen: Bestätigungsmail (braucht k10), Admin-Seiten (Frontend), Verschlüsselung des TOTP-Secrets.

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Login mit falschem Passwort gleich schnell wie mit unbekannter Mail
- Route ohne Recht → 403
- Setup ohne Token → 403, nach erstem Owner gesperrt

## Snippets aus Reusable

- [`httponly-session-cookie`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/httponly-session-cookie)
- [`scrypt-passwort-hash-ohne-abhaengigkeit`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/scrypt-passwort-hash-ohne-abhaengigkeit)
- [`login-ohne-timing-leck`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/login-ohne-timing-leck)
- [`registrierung-ohne-konto-enumeration`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/registrierung-ohne-konto-enumeration)
- [`erster-owner-nur-mit-setup-token`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/erster-owner-nur-mit-setup-token)
- [`totp-2fa-mit-backup-codes`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/totp-2fa-mit-backup-codes)
- [`passkeys-webauthn-simplewebauthn`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/passkeys-webauthn-simplewebauthn)
- [`rollen-guard-mit-decorator`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/rollen-guard-mit-decorator)
- [`passwort-gegen-leaks-pruefen-hibp`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/passwort-gegen-leaks-pruefen-hibp)
- [`feldverschluesselung-mit-such-hash`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/feldverschluesselung-mit-such-hash)
