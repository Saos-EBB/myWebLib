-- Demo-Daten des alten S3-Shops: Kopie der Seeds aus früherer Shop (privat) b7ea351, backend/src/database/seeds/seed-shop.ts (10 Artikel, 9 Varianten, vat_rate 19 wie dort).
-- Preise brutto in Cent; stock 1 = Einzelstück, NULL = auf Bestellung; production_days = Fertigungszeit (`lead` im Seed). Keine Bilder, keine Rabattcodes.

INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$TOP-SALBEI$t$, $t$Crop Top „Nachtschatten“$t$, $t$Kurzes Top mit Muschelmuster aus 100 % Baumwolle in tiefem Schwarz. Breite Träger, im Nacken zum Binden.

Größe S/M, Brustumfang ca. 82–90 cm. Handwäsche, liegend trocknen.$t$, 'tops', 5900, 19, 1, NULL, now() - make_interval(days => 2));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$TOP-SONNE$t$, $t$Granny-Square-Top „Dunkle Rose“$t$, $t$Aus einzelnen Granny Squares in Weinrot, Altrosa und Schwarz zusammengesetzt. Wird nach deinen Maßen gehäkelt.

Baumwolle, Handwäsche.$t$, 'tops', 6900, 19, null, 14, now() - make_interval(days => 5));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$TOP-NACHT$t$, $t$Neckholder „Mitternacht“$t$, $t$Neckholder in Dunkelblau mit feinem Netzmuster am Saum. Rückenfrei, zwei Bänder zum Binden.

Größe XS/S. Baumwolle-Leinen-Mischung.$t$, 'tops', 5400, 19, 1, NULL, now() - make_interval(days => 9));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$TOP-ROSE$t$, $t$Bandeau „Granat“$t$, $t$Schlichtes Bandeau-Top in dunklem Granatrot, gerippt und dehnbar. Passt gut unter offene Hemden.

Einheitsgröße, dehnt sich von ca. 76 bis 92 cm.$t$, 'tops', 4500, 19, 2, NULL, now() - make_interval(days => 14));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$CARD-HAFER$t$, $t$Cardigan „Rabenfeder“$t$, $t$Weiter, gemütlicher Cardigan in Anthrazit mit Puffärmeln und Knöpfen in Altgold. Wird auf Bestellung gehäkelt.

Merino-Baumwolle, Handwäsche kalt.$t$, 'cardigans', 12900, 19, null, 28, now() - make_interval(days => 4));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$CARD-PATCH$t$, $t$Patchwork-Jacke „Waldgeist“$t$, $t$Kurze Jacke aus Granny Squares in Moosgrün, Pflaume und Schwarz. Ein Einzelstück, so gibt es sie nur einmal.

Größe M. Acryl-Woll-Mischung, Wäsche im Wollprogramm.$t$, 'cardigans', 14900, 19, 1, NULL, now() - make_interval(days => 20));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$TASCHE-MARKT$t$, $t$Netztasche „Spinnennetz“$t$, $t$Leichte Netztasche im Spinnennetz-Muster, für den Markt oder den Friedhofsspaziergang. Lange Henkel, passt über die Schulter.

Recyceltes Baumwollgarn, waschbar bei 30 °C.$t$, 'taschen', 3200, 19, null, 5, now() - make_interval(days => 7));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$TASCHE-MOND$t$, $t$Halbmond-Tasche „Luna“$t$, $t$Kleine Schultertasche in Halbmondform mit Reißverschluss und Innenfutter. Farbe: Mitternachtsblau.

Ca. 26 × 14 cm.$t$, 'taschen', 3900, 19, 1, NULL, now() - make_interval(days => 11));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$ACC-BUCKET$t$, $t$Bucket Hat „Fledermaus“$t$, $t$Fester Bucket Hat in Schwarz mit kleinen Fledermäusen rundum. Wird in deiner Kopfweite gehäkelt.

Baumwolle, formstabil.$t$, 'accessoires', 2900, 19, null, 7, now() - make_interval(days => 3));
INSERT INTO shop_products (sku, title, description, category, price_cents, vat_rate, stock, production_days, created_at)
VALUES ($t$ACC-SCRUNCH$t$, $t$Scrunchie-Set „Gewitter“$t$, $t$Drei Haargummis in Schiefergrau, Pflaume und Schwarz. Weich, ziept nicht.

Baumwolle mit Gummiband.$t$, 'accessoires', 1200, 19, 6, NULL, now() - make_interval(days => 16));

INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$S$t$, null, 0, 0 FROM shop_products WHERE sku = $t$TOP-SONNE$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$M$t$, null, 0, 1 FROM shop_products WHERE sku = $t$TOP-SONNE$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$L$t$, null, 0, 2 FROM shop_products WHERE sku = $t$TOP-SONNE$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$S/M$t$, null, 0, 3 FROM shop_products WHERE sku = $t$CARD-HAFER$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$L/XL$t$, null, 1000, 4 FROM shop_products WHERE sku = $t$CARD-HAFER$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$XS/S$t$, 1, 0, 5 FROM shop_products WHERE sku = $t$TOP-ROSE$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$M/L$t$, 1, 0, 6 FROM shop_products WHERE sku = $t$TOP-ROSE$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$Schwarz$t$, null, 0, 7 FROM shop_products WHERE sku = $t$ACC-BUCKET$t$;
INSERT INTO shop_product_variants (product_id, label, stock, price_delta_cents, position)
SELECT id, $t$Weinrot$t$, null, 0, 8 FROM shop_products WHERE sku = $t$ACC-BUCKET$t$;
