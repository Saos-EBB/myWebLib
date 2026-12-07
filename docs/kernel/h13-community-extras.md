# H13 Community-Extras (S4)

**Ziel:** Abschaltbare S4-Module als Kernel-Module.

**Wartet auf:** H11 und H05. **Thread:** S4-Extras.

## Module
| Modul | Quelle (Zeilen) | requires | uses |
|---|---|---|---|
| board | `core/board` (366) | auth, profile | security, chat |
| care | `core/care` (606, caretaker + orgs) | auth | notifications, chat |
| coins | `hidden/coin` (378) + Coins-Teil aus `core/payment` | auth, payment | – |
| hidden | `hidden/beef` (2400), `teeth` (165), `badge` (94) | auth, coins | notifications |
| s4shop | `core/shop` (3218) – prüfen, ob es das S3-Modul `shop` (H09) nutzen kann | auth, payment | – |

Heute besteht ein Zyklus beef ↔ coin ↔ badge ↔ teeth (Imports in `skeletons/s4-community/backend/src/modules/hidden`). Auflösung: coins bietet Port `coins.transfer(...)`, beef/teeth/badge werden ein Modul `hidden`.
Snippet: Reusable `db/buchungen-nummern/guthaben-ledger-idempotent`.

## PRs
1. board, 2. care, 3. coins, 4. hidden, 5. shop-Entscheidung (eigener PR mit Vergleich S3-shop vs. S4-shop).
