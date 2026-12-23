🇬🇧 English · [🇩🇪 Deutsch](README.de.md)

# myWebLib

A TypeScript library for customer websites, shops and small web apps: one small kernel, 35 pluggable modules, a shared frontend kit and 9 fictional demo tenants. A tenant is a data file that picks modules and configures them; the kernel loads, checks, migrates and wires everything.

Built with Claude Code as a helper. I decide, review and test.

## The four lines

- **Why:** My first approach was one skeleton per kind of site (product page, shop, community). Each had its own backend, its own login and its own database migrations. Every fix had to be done three times, and every new customer meant copying a skeleton and drifting away from it.
- **What I built:** One kernel (`packages/kernel`) and 35 modules (`module/`). A customer is a data folder (`clients/<slug>/tenant.json` plus content and legal texts). The kernel validates the module descriptions, orders them by dependency, migrates, mounts routes, connects events and jobs, collects the privacy declarations and runs self-tests. A frontend kit (`packages/web`) renders the pages.
- **The hard part:** Moving all tenants from three working skeletons (shop, product page, community) onto one kernel, then deleting the skeletons. The order was fixed: first make the kernel capable (accounts, GDPR, queue, mail, realtime, theme), then build the modules in dependency waves, then migrate the tenants group by group, and delete only when everything was green. The final cleanup removed about 165,000 lines of skeleton code in one reviewed change. (The skeletons are not part of this public history, so that change does not show up here.)
- **Next:** Keep hardening (the system is reviewed internally on a regular basis), fill in the customer-specific values that must come from the owner (prices, deadlines, tax notes stay unset until then), and explore the harness idea below.

## Architecture

```mermaid
flowchart TD
  DB[(PostgreSQL<br/>one instance per tenant)]
  K[Kernel<br/>loader, accounts, GDPR, events, queue, mail, realtime, theme]
  M1[Content modules]
  M2[Sales modules]
  M3[Community modules]
  M4[Automation modules]
  W[Frontend kit<br/>tokens, atoms, blocks, layouts]
  C[Tenant<br/>one data file + content]
  DB --> K
  K --> M1
  K --> M2
  K --> M3
  K --> M4
  M1 --> W
  M2 --> W
  M3 --> W
  M4 --> W
  C -. selects and configures .-> K
```

- **Database:** PostgreSQL. Each module owns its schema and its own database role, with versioned migrations. Queue and cron also live in Postgres, so there is no extra service such as Redis.
- **Modules (35):** content (pages, media, uploads, virus scan, web kit, studio, search), contact (forms, newsletter, support, notifications, chat, mail inbox), money (payments, invoices, credit, memberships, receipts), shop (catalog, orders, reviews, complaints), appointments and work (bookings, calendar, jobs), community (profiles, moderation, board, matching, organisations, places, games) and automation (local language models, knowledge base, classification with a feedback loop).
- **Frontend kit:** tokens, atoms, blocks, layouts, pages. Components read only design tokens, so a new look does not touch logic.
- **Tenant:** one data file plus content. It picks one of three delivery forms: static (content only), kernel (content plus modules) or app (modules only).

## The module contract

Every module answers three questions before the kernel loads it: what it needs (other modules, configuration, secrets), what it brings (routes, migrations, UI pages and blocks, events, permissions, jobs) and which rules it keeps (which personal data it stores and why, how it exports and deletes it, and a self-test). Two rules are enforced by tests: no module imports another module (they talk through events, ports and snapshots), and a module without a data-handling declaration does not load.

Events carry only identifiers, never text, and are delivered after the database commit. From the privacy declarations the kernel derives the record of processing activities, the data export for one person and deletion or pseudonymisation for one person.

## Lessons learned

- Make the contract strict early. Most of the later speed came from a loader that refuses bad modules.
- Events with only identifiers prevent cycles and keep tests honest. Tests that trigger an event must wait for it, otherwise it leaks into the next test.
- One database instance per customer is easier to reason about than a tenant column in every table.
- Never invent business values. Unset stays unset, and the feature refuses to run until the owner sets it.
- Delete only after everything is green, in one reviewed step.

## Performance (load tests)

Own measurements on a laptop (15 W, 12 cores), realistic request mix, same load generator for all versions, requests per second. These are not production numbers.

| | Version | req/s |
|---|---|---|
| Before | Original shop | 600 |
| Before | TypeScript version | 400 (its shop part: 1,400) |
| Before | Python version | 200 |
| Before | Java version | 100 |
| Before | Kernel right after the rebuild, before performance fixes | board 400, matching 600, shop not measurable (throttled) |
| After | Shop, realistic mix | 10,000 (9,925 and 9,950 in two runs, under 1 % errors, p95 under 500 ms) |
| After | Every single endpoint of shop, board and matching | at least 2,500 in two runs, except "send message" |
| After | "Send message" | about 2,000 to 2,160 (the laptop's limit for writes / WAL) |

The "after" values are from 23 December 2026, after the rebuild and an optimisation loop. Login is left out on purpose: password hashing (scrypt) is meant to be expensive, so it stays slow.

## Try it

```sh
npm ci
npm test          # builds packages/ and runs all tests; database tests only with KERNEL_TEST_PG
```

Starting a tenant with a database is described in [docs/starten.md](docs/starten.md), the overview is in [docs/overview.md](docs/overview.md). The docs and code comments are in German.

## Not in this repo

Internal planning notes, the old skeletons, my own seed data and the reports of internal security reviews are not public. Comments that name `s2-product/…`, `s3-shop/…` or `s4-community/…` point to those old skeletons. The history has about 280 commits since 19 November 2026.

## Harness idea (outlook)

Because the contract is machine-checkable, a coding agent can add a module or a tenant and gets objective feedback at once (types, tests, self-tests, licence check). An agent harness on top of that would come close to a small software factory. That is an idea I am exploring, not a finished product.

## License

All rights reserved, see [LICENSE](LICENSE). The code is public for reading and review only; you may not use, copy, modify or distribute it.
