# H15 Kernel-Storage mit S3 (MinIO)

**Ziel:** `ctx.storage` kann außer der lokalen Platte (H01) auch S3-kompatiblen Speicher. S4 legt Medien heute in MinIO ab (`skeletons/s4-community/deploy/compose.yml:17-18`, `backend/src/common/storage/object-storage.helper.ts`).

**Wartet auf:** H01. **Blockiert:** H11 (media). **Thread:** Kernel (nach H02).

## Vertrag
- `client.json → storage: { type: "local", path } | { type: "s3", endpoint, bucket, region }`, Schlüssel nur aus Env.
- Jedes Modul sieht nur Schlüssel unter `<modul>/` (Pfadschutz wie Reusable `db/dateispeicher/storage-pfadschutz-ohne-symlinks`).
- Methoden: `put(key, stream, contentType)`, `get(key)` mit Range, `delete(key)`, `exists(key)`.
- Bucket-Anlage idempotent beim Start (heute `backend/src/database/tenant-init.ts`).

## PRs
1. Interface + lokale Umsetzung mit Pfadschutz und Tests. 2. S3-Umsetzung mit `@aws-sdk/client-s3`, Test gegen MinIO-Container.
