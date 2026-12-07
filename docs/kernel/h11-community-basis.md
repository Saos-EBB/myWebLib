# H11 Community-Basis (S4)

**Ziel:** Die S4-Grundmodule als Kernel-Module mit eigenen Schemas. Heute importieren sie sich gegenseitig im Kreis (z. B. auth → profile, profile → auth, profile → matching, moderation → profile, ermittelt per `grep "from '../"` in `skeletons/s4-community/backend/src/modules`). Der Kernel verbietet Zyklen, also werden diese Aufrufe Ports oder Events.

**Wartet auf:** H04. **Thread:** S4-Basis.

## Module und Abhängigkeiten (Ziel)
| Modul | Quelle (Zeilen) | requires | uses |
|---|---|---|---|
| media | `core/media` (461) | auth | security |
| profile | `core/profile` (1901), `core/cities` (68) | auth, media, legal | security |
| security | `core/moderation` (747) | auth | – |
| notifications | `core/notifications` (339) | auth | – |
| support | `core/support` (78) | – | auth |

Vorbild für Grenzen und Ports: yb-java `mod-media`, `mod-profile`, `mod-security` (Ports `profile.card`, `media.claim`, `security.is_blocked`, `security.create_case`).

## PRs
1. Gemeinsame TypeORM-Entities (`src/entities`) auf Modul-Schemas aufteilen, Plan als Tabelle im PR (Entity → Modul). Fremdschlüssel über Schemagrenzen nur auf `auth.users`.
2. media, 3. security, 4. profile (inkl. cities), 5. notifications + support. Je: Ports statt Imports, Jest-Specs aus S4 grün.

## Achtung
S4 nutzt heute `ModuleBroker` (`modules/shared/broker`). Er wird durch Kernel-Events/Ports ersetzt, nicht mitgenommen.
