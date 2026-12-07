# H12 Community-Sozial (S4)

**Ziel:** Matching und Chat als Kernel-Module.

**Wartet auf:** H11. **Thread:** S4-Sozial.

## Module
| Modul | Quelle (Zeilen) | requires | uses |
|---|---|---|---|
| connections | aus `core/matching` (719): Anfrage, Match, Lösen | auth | security, profile |
| discover | aus `core/matching`: Vorschläge, Like, Skip | profile, connections | security |
| chat | `core/chat` (1227) | connections, profile, media | security |

Heute importiert matching auch payment (Premium) und chat. Premium wird ein Port von payment/coins (H13), chat-Aufrufe werden Events (`MatchCreated`).
Vorbild: yb-java `mod-connections`, `mod-discover`, `mod-chat`; Snippet Reusable „Gelesen, Tippen, Online nur gegenseitig“.

## PRs
1. connections, 2. discover, 3. chat (REST), 4. chat Echtzeit (Socket.io bleibt, Frontend erwartet es).
