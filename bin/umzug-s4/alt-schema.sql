-- Ausschnitt des alten S4-Schemas (nur Tabellen und Spalten, die bin/umzug-s4.mjs liest).
-- Herkunft: skeletons/s4-community/backend/migrations/001_baseline.sql (users, profiles, conversations, messages, swipes,
-- matches, reports, admin_tickets und ihre Typen) und 006_board_and_care.sql (board_posts, board_public_consents).
-- Eigene Kopie, damit die Tests nach dem Löschen des Skeletts weiterlaufen. Weggelassen: Indizes, Trigger, geography
-- (kein PostGIS in der alten Test-DB), alle Spalten, die der Umzug nicht braucht. Nur für Tests und Demo-Kopien.
CREATE TYPE user_role AS ENUM ('user', 'admin', 'org', 'owner');
CREATE TYPE report_reason AS ENUM ('harassment', 'spam', 'fake', 'sexual', 'abuse');
CREATE TYPE report_status AS ENUM ('open', 'reviewed', 'closed');
CREATE TYPE ticket_status AS ENUM ('open', 'reviewed', 'resolved', 'dismissed');
CREATE TYPE ticket_type AS ENUM ('nickname', 'image', 'audio', 'other', 'support_request');
CREATE TYPE message_type AS ENUM ('text', 'image', 'audio');
CREATE TYPE conversation_status AS ENUM ('active', 'blocked', 'deleted');

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email bytea,
    password_hash varchar,
    role user_role NOT NULL DEFAULT 'user',
    is_banned boolean NOT NULL DEFAULT false,
    ban_reason text,
    ban_expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    pseudonymized_at timestamptz
);
CREATE TABLE profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    nickname varchar(30) NOT NULL,
    birthdate date NOT NULL,
    bio text,
    city varchar(100),
    is_published boolean NOT NULL DEFAULT false,
    show_bio boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_a_id uuid NOT NULL REFERENCES users(id),
    user_b_id uuid NOT NULL REFERENCES users(id),
    status conversation_status NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT now(),
    last_message_at timestamptz,
    purged_at timestamptz,
    deleted_at_a timestamptz,
    deleted_at_b timestamptz,
    CHECK (user_a_id < user_b_id)
);
CREATE TABLE messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id uuid NOT NULL REFERENCES users(id),
    content text,
    media_id uuid,
    type message_type NOT NULL DEFAULT 'text',
    is_deleted boolean NOT NULL DEFAULT false,
    sent_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    purged_at timestamptz
);
CREATE TABLE swipes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    swiper_id uuid NOT NULL REFERENCES users(id),
    swiped_id uuid NOT NULL REFERENCES users(id),
    action varchar(10) NOT NULL CHECK (action IN ('like', 'skip')),
    swiped_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE matches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_a_id uuid NOT NULL REFERENCES users(id),
    user_b_id uuid NOT NULL REFERENCES users(id),
    conversation_id uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id uuid NOT NULL REFERENCES users(id),
    reported_user_id uuid NOT NULL REFERENCES users(id),
    message_id uuid,
    reason report_reason NOT NULL,
    description text,
    status report_status NOT NULL DEFAULT 'open',
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);
CREATE TABLE admin_tickets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type ticket_type NOT NULL,
    status ticket_status NOT NULL DEFAULT 'open',
    user_id uuid,
    context jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE board_posts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind varchar(10) NOT NULL CHECK (kind IN ('search', 'offer', 'gift', 'meet')),
    title varchar(80) NOT NULL,
    body text NOT NULL,
    street varchar(80),
    visibility varchar(10) NOT NULL CHECK (visibility IN ('street', 'r500', 'r1000', 'kiez', 'public')),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);
CREATE TABLE board_public_consents (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    accepted_at timestamptz NOT NULL DEFAULT now()
);
