// Legt eine alte S4-Datenbank mit Demo-Daten an (für Tests und die Browser-Prüfung des Umzugs).
// Herkunft: skeletons/s4-community/backend/src/database/seeds/demo-users.yaml (Nicknamen, Rollen, Städte),
// demo-relations.yaml (Chats der Hero-Konten, Blocks entfallen) und seed-board-care.ts (Aushänge).
// Eine feste Teilmenge, kein Import der YAML-Dateien: Owner, Admin und sechs Hero-Konten, dazu je ein gelöschtes,
// ein gesperrtes und ein nicht veröffentlichtes Konto, damit alle Regeln des Umzugs vorkommen.
// Mail-Adressen sind mit einem Test-Schlüssel verschlüsselt (v2-GCM, bei einem Konto Alt-CBC). Echte Daten fasst das Skript nie an.
import { createCipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const TEST_SCHLUESSEL = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), "alt-schema.sql");

/** Wie `encryptField` im alten Backend (v2: AES-256-GCM, Format "v2:" | IV | Tag | Chiffrat). */
export function verschluessele(wert, schluesselHex = TEST_SCHLUESSEL, alt = false) {
  const key = Buffer.from(schluesselHex, "hex");
  if (alt) {
    const iv = randomBytes(16);
    const c = createCipheriv("aes-256-cbc", key, iv);
    return Buffer.concat([iv, c.update(wert, "utf8"), c.final()]);
  }
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(wert, "utf8"), c.final()]);
  return Buffer.concat([Buffer.from("v2:"), iv, c.getAuthTag(), enc]);
}

const T = (tage, stunden = 0) => new Date(Date.now() - tage * 86_400_000 - stunden * 3_600_000).toISOString();
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// Personen: [nr, Nickname, Mail, Rolle, Stadt, veröffentlicht, Besonderheit]
export const PERSONEN = [
  [1, "gandalf", "gandalf@demo.example.com", "owner", "Hamburg", true, ""],
  [2, "gutz", "gutz@demo.example.com", "admin", "Berlin", true, ""],
  [3, "saos43", "saos43@demo.example.com", "user", "München", true, "alt-cbc"],
  [4, "sid", "sid@demo.example.com", "user", "Berlin", true, ""],
  [5, "madi", "madi@demo.example.com", "user", "Frankfurt", true, ""],
  [6, "makima", "makima@demo.example.com", "user", "Düsseldorf", true, ""],
  [7, "robin", "robin@demo.example.com", "user", "Berlin", true, ""],
  [8, "tifa", "tifa@demo.example.com", "user", "Hamburg", false, "privat"],
  [9, "geloescht9", "weg@demo.example.com", "user", "Köln", true, "geloescht"],
  [10, "gesperrt10", "bann@demo.example.com", "user", "Köln", true, "gesperrt"],
];

/** Erwartete Zahlen für die Tests (aus den Daten unten abgeleitet, nicht geraten). */
export const ERWARTET = {
  konten: 9, profile: 9, unterhaltungen: 3, nachrichten: 6, beitraege: 3, swipes: 4, treffer: 1, meldungen: 2, sperren: 1, tickets: 1,
};

export async function legeAltDbAn(url, schluessel = TEST_SCHLUESSEL) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(readFileSync(SCHEMA, "utf8"));
    for (const [nr, nick, mail, rolle, stadt, veroeffentlicht, extra] of PERSONEN) {
      const geloescht = extra === "geloescht";
      await c.query(
        `INSERT INTO users (id, email, password_hash, role, is_banned, ban_reason, ban_expires_at, created_at, deleted_at, pseudonymized_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
        [ID(nr), verschluessele(mail, schluessel, extra === "alt-cbc"), "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ0123", rolle,
          extra === "gesperrt", extra === "gesperrt" ? "Spam im Brett" : null, extra === "gesperrt" ? T(-3) : null, T(30 - nr), geloescht ? T(2) : null]);
      await c.query(
        `INSERT INTO profiles (user_id, nickname, birthdate, bio, city, is_published, show_bio) VALUES ($1, $2, '1995-05-05', $3, $4, $5, $6)`,
        [ID(nr), nick, nr === 7 ? "" : `Hallo, ich bin ${nick}.`, stadt, veroeffentlicht, nr !== 5]);
    }
    // Chats: 3-4 (aktiv, 3 Nachrichten, davon eine gelöscht), 4-5 (aktiv, Bildnachricht ohne Text + 1 Text), 5-6 (von Person 5 gelöscht: nur 6 bleibt),
    // 1-9 (mit gelöschtem Konto), 6-7 (purged).
    const chat = async (nr, a, b, status, extra = {}) => c.query(
      `INSERT INTO conversations (id, user_a_id, user_b_id, status, last_message_at, purged_at, deleted_at_a) VALUES ($1, $2, $3, $4, now(), $5, $6)`,
      [ID(nr), ID(a), ID(b), status, extra.purged ?? null, extra.geloeschtA ?? null]);
    await chat(101, 3, 4, "active");
    await chat(102, 4, 5, "active");
    await chat(103, 5, 6, "active", { geloeschtA: T(1) });
    await chat(104, 1, 9, "active");
    await chat(105, 6, 7, "active", { purged: T(1) });
    const msg = (nr, k, von, inhalt, extra = {}) => c.query(
      `INSERT INTO messages (id, conversation_id, sender_id, content, media_id, type, is_deleted, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ID(nr), ID(k), ID(von), inhalt, extra.medium ?? null, extra.medium ? "image" : "text", extra.geloescht ?? false, T(0, 10 - (nr % 10))]);
    await msg(201, 101, 3, "Hi sid, kommst du morgen zum Treffen?");
    await msg(202, 101, 4, "Klar, um sieben.");
    await msg(203, 101, 3, "Das hätte ich nicht schreiben sollen", { geloescht: true });
    await msg(204, 102, 4, null, { medium: ID(900) });
    await msg(205, 102, 5, "Schön!");
    await msg(206, 103, 5, "Bin schon weg hier");
    await msg(207, 103, 6, "Dann bis bald");
    await msg(208, 104, 1, "Willkommen");
    await msg(209, 105, 6, "Alt");
    // Swipes und Treffer (4-5 gegenseitig, Treffer mit user_a < user_b), Swipe auf gelöschtes Konto fällt weg.
    const swipe = (nr, von, auf, a) => c.query(`INSERT INTO swipes (id, swiper_id, swiped_id, action) VALUES ($1, $2, $3, $4)`, [ID(nr), ID(von), ID(auf), a]);
    await swipe(301, 4, 5, "like");
    await swipe(302, 5, 4, "like");
    await swipe(303, 6, 7, "skip");
    await swipe(304, 7, 6, "like");
    await swipe(305, 3, 9, "like");
    await c.query(`INSERT INTO matches (id, user_a_id, user_b_id) VALUES ($1, $2, $3), ($4, $5, $6)`, [ID(401), ID(4), ID(5), ID(402), ID(3), ID(9)]);
    // Aushänge: öffentlich mit Einwilligung, Straße (→ angemeldet), abgelaufen, gelöscht.
    const post = (nr, autor, kind, titel, vis, extra = {}) => c.query(
      `INSERT INTO board_posts (id, author_id, kind, title, body, street, visibility, expires_at, created_at, deleted_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [ID(nr), ID(autor), kind, titel, `Text zu ${titel}`, extra.strasse ?? null, vis, extra.ablauf ?? T(-10), T(2), extra.geloescht ?? null]);
    await post(501, 7, "offer", "Fahrrad zu verschenken", "public");
    await post(502, 4, "search", "Suche Leiter", "street", { strasse: "Erfundenstraße" });
    await post(503, 6, "meet", "Spieleabend im Hof", "r500");
    await post(504, 5, "gift", "Alte Bücher", "kiez", { ablauf: T(1) });
    await post(505, 7, "offer", "Gelöschter Aushang", "public", { geloescht: T(1) });
    await c.query(`INSERT INTO board_public_consents (user_id) VALUES ($1)`, [ID(7)]);
    // Meldungen: 4 meldet 10 wegen abuse (Nachricht), 5 meldet 10 wegen spam; dazu eine geschlossene und eine mit gelöschtem Melder (fällt weg).
    const rep = (nr, von, gegen, grund, status, msgId = null) => c.query(
      `INSERT INTO reports (id, reporter_id, reported_user_id, message_id, reason, description, status) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [ID(nr), ID(von), ID(gegen), msgId, grund, `Beschreibung ${nr}`, status]);
    await rep(601, 4, 10, "abuse", "open", ID(205));
    await rep(602, 5, 10, "spam", "closed");
    await rep(603, 9, 10, "fake", "open");
    // Support: eine Anfrage, ein Prüfticket (entfällt).
    await c.query(`INSERT INTO admin_tickets (id, type, status, user_id, context) VALUES ($1, 'support_request', 'open', $2, $3), ($4, 'nickname', 'open', $2, '{}')`,
      [ID(701), ID(4), JSON.stringify({ email: "sid@demo.example.com", message: "Ich komme nicht in mein Konto" }), ID(702)]);
  } finally {
    await c.end();
  }
}
