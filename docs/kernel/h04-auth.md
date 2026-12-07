# H04 Modul auth

**Ziel:** Ein Konto-Modul für alle Stufen: S2/S3 nur Betreiber (owner, admin), S4 zusätzlich Mitglieder. Käufer in S2/S3 bleiben Gäste mit signiertem Order-Token (gehört zu checkout/shop, nicht hierher).

**Wartet auf:** H03. **Thread:** legal+auth.

## Vertrag
- `name: "auth"`, `requires: ["legal"]`.
- Config: `auth.members: false|true` (S4 true), `auth.passkeys: true|false`.
- `dbPorts`: `auth.role_of(uuid)`, `auth.set_ban(uuid, timestamptz)`, `auth.revoke_sessions(uuid)`.
- Code-Port `Principal` (aktueller User aus Cookie) über `ctx.provide`, Guards `@RequiresRole("owner"|"admin"|"member")` in `packages/ports`.

## Quelle (myWebLib)
- S2: `skeletons/s2-product/api/src/admin.controller.ts` (99), `passkeys.controller.ts` (125), Migration `005_admin_passkeys.sql`.
- S3: `skeletons/s3-shop/backend/src/modules/auth/`, `src/common/auth/`, Migrationen `008_admin_password.sql`, `015_session_version.sql`.
- S4: `skeletons/s4-community/backend/src/modules/core/auth/` (891 Zeilen). Heute hängt S4-auth an profile (Import) – das wird ein Port/Event, kein Import.
- Vorbild yb-java `mod-auth/` und Snippets Reusable `backend/auth/login-limit-ohne-aussperren`, `passwort-reset-ohne-konto-enumeration`, `neues-geraet-per-mail-bestaetigen`, `passkeys-webauthn-simplewebauthn`.

## PRs
1. Schema `users`, `sessions` (widerrufbar, Session-Version wie S3 015), Login Betreiber mit scrypt wie S3, Logout, Guard. Tests: falsches Passwort, Sperre, Session widerrufen.
2. Passkeys für Betreiber (aus S2), Setup-Token für ersten Owner (Snippet `ersten Owner nur mit Setup-Token`).
3. Mitglieder (nur bei `members: true`): Registrierung mit Einwilligung über `legal.record_consent`, Mail-Bestätigung, Passwort-Reset ohne Enumeration, Login-Limit. Event `UserRegistered` in `packages/ports` statt direktem Aufruf von profile.
4. Ports `role_of`, `set_ban`, `revoke_sessions`, DSGVO-Hook.

## Akzeptanz
API-Pfade und Cookie-Namen der drei Skelette bleiben, Frontends unverändert lauffähig (geprüft in H08/H10/H14).
