-- mail-eingang: Postfach-Stand, eingegangene Mails, Antwort-Entwürfe (Handoff docs/kernel/module/mail-eingang.md)

-- Genau eine Zeile: wie weit das Postfach gelesen ist. Wechselt uid_validity, fängt die Zählung bei 0 an.
CREATE TABLE postfach_stand (
    id           integer     PRIMARY KEY CHECK (id = 1),
    uid_validity text,
    letzte_uid   bigint      NOT NULL DEFAULT 0 CHECK (letzte_uid >= 0),
    geaendert    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO postfach_stand (id) VALUES (1);

-- Personenbezug: absender, betreff, text. Absender sind Dritte ohne Nutzer-ID.
CREATE TABLE received_mails (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    uid_validity text        NOT NULL,
    uid          bigint      NOT NULL CHECK (uid > 0),
    message_id   text        CHECK (length(message_id) <= 998),
    absender     text        NOT NULL CHECK (length(absender) BETWEEN 1 AND 320),
    betreff      text        NOT NULL CHECK (length(betreff) <= 1000),
    -- auf 20 000 Zeichen gekürzt; null = kein text/plain-Teil
    text         text        CHECK (length(text) <= 20000),
    eingegangen  timestamptz NOT NULL,
    status       text        NOT NULL DEFAULT 'neu' CHECK (status IN ('neu', 'eingestuft', 'fehler', 'ohne_text')),
    kategorie    text        CHECK (kategorie ~ '^[a-z][a-z0-9_]*$'),
    lauf_id      uuid,
    aktion       text        CHECK (length(aktion) <= 60),
    auto_antwort boolean     NOT NULL DEFAULT false,
    erstellt     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (uid_validity, uid)
);
CREATE UNIQUE INDEX received_mails_message_id ON received_mails (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX received_mails_eingegangen ON received_mails (eingegangen DESC, id);
CREATE INDEX received_mails_status ON received_mails (status, eingegangen);

-- Höchstens ein Entwurf je Mail (UNIQUE). Hängt per CASCADE an der Mail.
CREATE TABLE outgoing_drafts (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    mail_id          uuid        NOT NULL REFERENCES received_mails (id) ON DELETE CASCADE UNIQUE,
    empfaenger       text        NOT NULL CHECK (length(empfaenger) BETWEEN 1 AND 320),
    betreff          text        NOT NULL CHECK (length(betreff) <= 1010),
    text             text        NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    status           text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'gesendet')),
    freigegeben_von  uuid,
    freigegeben      timestamptz,
    erstellt         timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, UPDATE ON postfach_stand TO mail_eingang;
GRANT SELECT, INSERT, UPDATE, DELETE ON received_mails, outgoing_drafts TO mail_eingang;
