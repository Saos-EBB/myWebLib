-- Fixture für die Umstellung S3 → Kernel (U-s3): die Tabellen, die bin/s3-umstellen-lib.mjs `leseAlt` liest, in der Form des alten S3-Shops.
-- Herkunft: früherer Shop (privat) b7ea351, backend/migrations 007_shop.sql, 010_production_days.sql, 011_product_variants.sql, 013_offers.sql (listed),
-- 016_discount_codes.sql. Ohne Verweise auf `users` (nicht gelesen), ohne Trigger und Indizes. Nur zum Testen, wird nie in einen Betrieb gespielt.
CREATE TABLE shop_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    sku varchar(40) NOT NULL UNIQUE,
    title varchar(120) NOT NULL,
    description text NOT NULL DEFAULT '',
    category varchar(40) NOT NULL,
    price_cents integer NOT NULL,
    vat_rate numeric(4,2) NOT NULL DEFAULT 19.00,
    stock integer,
    active boolean NOT NULL DEFAULT true,
    production_days integer,
    listed boolean NOT NULL DEFAULT true,
    created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE shop_product_variants (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    product_id uuid NOT NULL REFERENCES shop_products(id) ON DELETE CASCADE,
    label varchar(60) NOT NULL,
    stock integer,
    price_delta_cents integer NOT NULL DEFAULT 0,
    position integer NOT NULL DEFAULT 0,
    active boolean NOT NULL DEFAULT true,
    UNIQUE (product_id, label)
);
CREATE TABLE shop_discount_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    code varchar(40) NOT NULL UNIQUE,
    percent_off integer,
    amount_off_cents integer,
    min_order_cents integer NOT NULL DEFAULT 0,
    max_uses integer,
    valid_until timestamptz,
    active boolean NOT NULL DEFAULT true,
    CHECK ((percent_off IS NULL) <> (amount_off_cents IS NULL))
);
