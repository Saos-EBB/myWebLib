# @mylib/modul-orgs

Organisationen mit Mitgliedern und Rollen, optional Betreuung (Care). Handoff: `docs/kernel/module/orgs.md`, Entwurf und Stand: `docs/plan/status/N-orgs.md`.

- Idee aus `skeletons/s4-community` (`core/care`: `org.*`, `care.*`), neu geschnitten, kein Code kopiert. Braucht `profil`.
- Config (`tenant.module.orgs`): `care` (Standard `false`). Aus: alle Betreuungsrouten 404, Org-Antworten ohne Betreuungen.
- Recht `orgs.verwalten` = Organisationen anlegen. Org-Admin ist die Rolle `admin` in `mitgliedschaften`, kein Kernel-Recht: Mitglieder hinzufügen/entfernen darf nur ein Org-Admin (auch Inhaber von `orgs.verwalten` ohne Admin-Rolle nicht).
- Routen (alle mit Sitzung, sonst 401):
  - `GET /api/orgs` eigene Orgs; `POST /api/orgs` (Recht) `{ name, beschreibung? }` → 201 `{ id }`, Ersteller wird `admin`, Audit `org_angelegt`.
  - `GET /api/orgs/:id` nur Mitglied (Nichtmitglied und unbekannt: 404), mit Namen aus dem Snapshot (`null`, wenn das Profil seit Aktivierung nie gespeichert wurde).
  - `POST /api/orgs/:id/mitglieder { nutzerId, rolle? }` nur Org-Admin → 201, 409 doppelt, 403 einfaches Mitglied, 404 Nichtmitglied; sendet `orgs.mitglied_hinzugefuegt`, Audit `mitglied_hinzugefuegt`. `DELETE /api/orgs/:id/mitglieder/:nutzerId` → 204, sich selbst 409, Audit `mitglied_entfernt`.
  - Care (nur mit `care`): `GET /api/orgs/betreuung`, `POST /api/orgs/betreuung { nutzerId, orgId?, ablauf? }` (der Anbietende wird Betreuer, die Person Betreute), `POST …/:id/annehmen` nur die betreute Person, `DELETE …/:id` beide Seiten. Abgelaufene sind unsichtbar, ein abgelaufenes Paar wird beim erneuten Einladen ersetzt. Beenden löscht die Zeile.
- Tabellen (Schema `orgs`): `organisationen`, `mitgliedschaften`, `betreuung`, `namen`. Konto-IDs ohne Fremdschlüssel. `namen` füllt der Hörer `profil.geaendert` (kein Port auf `profil`).
- `konto.geloescht` und `loeschen` entfernen Mitgliedschaften, Betreuungen beider Seiten und den Namen (idempotent); `export` liefert dieselben Daten.
- Nicht gebaut (Chat-Mitlesen, Kontaktfreigaben, Schutz setzen, Benachrichtigungen, Org bearbeiten/löschen, Austritt, Aufräum-Job): siehe `docs/plan/status/N-orgs.md`.
- Seiten (`ui/seiten.tsx`): `/orgs`, `/orgs/betreuung`, `/orgs/:id`, alle angemeldet. CSS `css/orgs.css`, nur Tokens (Token-Lint in `npm test`).
- Tests: `npm test -w module/orgs`, DB-Teil mit `KERNEL_TEST_PG`. Das Test-`profil` ist ein Stand-in (Module importieren sich nicht).
