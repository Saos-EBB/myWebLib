-- Stripe Checkout und Webhook-Duplikatsperre (zahlung Schritt 2)
ALTER TABLE zahlungen
    -- Checkout-Sitzung beim Anbieter (Stripe cs_…); bei fake leer
    ADD COLUMN anbieter_id text UNIQUE,
    -- Wohin der Käufer geht; beim zweiten Starten derselben Referenz wieder geliefert
    ADD COLUMN url text;

-- Jedes Anbieter-Ereignis wird höchstens einmal verarbeitet (gleiche tx wie die Statusänderung).
CREATE TABLE webhook_ereignisse (
    anbieter    text        NOT NULL,
    ereignis_id text        NOT NULL CHECK (length(ereignis_id) BETWEEN 1 AND 255),
    empfangen   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (anbieter, ereignis_id)
);

GRANT SELECT, INSERT ON webhook_ereignisse TO zahlung;
