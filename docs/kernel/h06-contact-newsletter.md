# H06 Module contact und newsletter

**Ziel:** Die zwei abschaltbaren S2-Module als Kernel-Module.

**Wartet auf:** H01. **Thread:** contact/newsletter.

## Quelle
- `skeletons/s2-product/api/src/modules/contact.module.ts` (32), `newsletter.module.ts` (51)
- Migrationen `skeletons/s2-product/api/migrations/002_newsletter_optin.sql`, `004_mail_limits.sql`
- Mail über `packages/mail` (Double-Opt-in, Tokens `MAIL_TOKENS` in `packages/core`)

## Vertrag
- `contact`: keine requires, Route `POST <prefix>/contact`, Rate-Limit, Mail an Betreiber.
- `newsletter`: keine requires, `POST <prefix>/newsletter` (Opt-in-Mail), `GET/POST <prefix>/newsletter/confirm` (Bestätigung per POST, keine Zustandsänderung per GET), Abmelden mit einem Klick (Snippet Reusable „Abmelden mit einem Klick“).
- Eigenes Schema je Modul, Tabellen aus den S2-Migrationen übernommen.

## PRs
1. contact, 2. newsletter. S2-API hat heute keine eigenen Tests (nur Smoke `skeletons/s2-product/smoke.mjs`), also je Modul neue Tests: Erfolg, Limit, Opt-in-Bestätigung per POST.
