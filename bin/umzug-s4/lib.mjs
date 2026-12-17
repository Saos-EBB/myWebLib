// Datenumzug S4 → Kernel-Module (U-s4, Spec docs/kernel/umstellung/u03-s4.md Schritt 2). Bibliothek zu bin/umzug-s4.mjs.
// Liest die alte YourBrand-Datenbank in einer READ-ONLY-Transaktion und schreibt je Modul über dessen eigene DB-Rolle
// (ModuleDb, wie im Betrieb) in die neuen Schemas. Alte UUIDs bleiben, ON CONFLICT DO NOTHING: ein zweiter Lauf ändert nichts.
// Snapshots anderer Module (chat.personen, matching.kandidaten, board.autoren) legt der Umzug nicht selbst an: er sendet je Profil
// `profil.geaendert` (als Rolle profil) und `moderation.gesperrt` (als Rolle moderation); der Kernel verteilt sie beim nächsten Start.
// Der Bericht enthält nur Zahlen und Gründe, nie Mail-Adressen, Namen oder Nachrichtentexte.
// Herkunft der Mail-Entschlüsselung: skeletons/s4-community/backend/src/common/crypto/crypto.helper.ts (decryptField, v2-GCM und Alt-CBC).
import { createDecipheriv } from "node:crypto";
import pg from "pg";
import kernel from "../../packages/kernel/dist/index.js";

const { ModuleDb, hashePasswort } = kernel;

/**
 * Rechtstexte als ENTWURF aus der Marke (tenant.json `marke`): Impressum mit Name, Anschrift und Mail, Datenschutz als Platzhalter mit dem Verantwortlichen.
 * Kein Rechtstext im Sinne des Gesetzes: er ist nicht geprüft und muss vor dem Livegang ersetzt werden (RECHTLICH OFFEN, U-app).
 * Fehlende Angaben stehen als `[ausfüllen]`, es wird nichts erfunden. Format wie `POST /api/dsgvo/rechtstexte`.
 */
export function rechtstexteAusMarke(marke) {
  const f = (w) => (typeof w === "string" && w.trim() ? w.trim() : "[ausfüllen]");
  const kopf = "**Entwurf.** Dieser Text ist eine Vorlage und noch nicht rechtlich geprüft. Vor dem Livegang prüfen und ersetzen lassen.";
  const gueltigAb = "2026-12-16T00:00:00Z";
  return {
    impressum: {
      art: "impressum", version: "1", sprache: "de", titel: "Impressum", gueltigAb,
      inhalt: `${kopf}\n\n## Angaben gemäß § 5 DDG\n\n${f(marke?.rechtlicherName)}\n${f(marke?.adresse)}\n\n## Kontakt\n\nE-Mail: ${f(marke?.email)}`,
    },
    datenschutz: {
      art: "datenschutz", version: "1", sprache: "de", titel: "Datenschutzerklärung", gueltigAb,
      inhalt: `${kopf}\n\n## 1. Verantwortliche\n\n${f(marke?.rechtlicherName)}\n${f(marke?.adresse)}\nE-Mail: ${f(marke?.email)}\n\n## 2. Verarbeitete Daten\n\n[ausfüllen: Zwecke, Rechtsgrundlagen, Speicherdauer, Empfänger. Die Grundlage liefert das Verarbeitungsverzeichnis des Kernels (Art. 30 DSGVO).]`,
    },
  };
}

/** Mail aus dem alten Feld: v2 = "v2:" | IV (12) | Tag (16) | Chiffrat (AES-256-GCM), sonst IV (16) | Chiffrat (AES-256-CBC). null bei Fehler. */
export function entschluesseleMail(buf, schluesselHex) {
  if (!buf) return null;
  try {
    const key = Buffer.from(schluesselHex, "hex");
    if (key.length !== 32) return null;
    let text;
    if (buf.subarray(0, 3).equals(Buffer.from("v2:"))) {
      const body = buf.subarray(3);
      const d = createDecipheriv("aes-256-gcm", key, body.subarray(0, 12));
      d.setAuthTag(body.subarray(12, 28));
      text = Buffer.concat([d.update(body.subarray(28)), d.final()]).toString("utf8");
    } else {
      const d = createDecipheriv("aes-256-cbc", key, buf.subarray(0, 16));
      text = Buffer.concat([d.update(buf.subarray(16)), d.final()]).toString("utf8");
    }
    const mail = text.trim().toLowerCase();
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) && mail.length <= 254 ? mail : null;
  } catch {
    return null;
  }
}

const ADMIN_RECHTE = ["moderation.bearbeiten", "support.bearbeiten", "profil.moderieren", "chat.moderieren", "board.moderieren"];
const MITGLIED_RECHTE = ["medien.hochladen"];
const GRUND = { harassment: "belaestigung", spam: "spam", fake: "fake", sexual: "sexuell", abuse: "sonstiges" };
const ART = { search: "suche", offer: "biete", gift: "verschenke", meet: "treffen" };
const BEGRENZE = (s, n) => (s ?? "").slice(0, n);

class Zaehler {
  constructor() { this.gelesen = 0; this.geschrieben = 0; this.uebersprungen = {}; }
  skip(grund, n = 1) { if (n > 0) this.uebersprungen[grund] = (this.uebersprungen[grund] ?? 0) + n; }
}

/**
 * @param {{ tenant: { module: Record<string, unknown> }, quelleUrl: string, ziel: { modulUrl: string, moduleSecret: string },
 *   schluessel: string, demoPasswort?: string, jetzt?: () => Date }} opt
 * @returns {Promise<{ quelleReadOnly: boolean, schritte: Record<string, { gelesen: number, geschrieben: number, uebersprungen: Record<string, number> }> }>}
 */
export async function umzug(opt) {
  const aktiv = new Set(Object.keys(opt.tenant.module));
  const jetzt = (opt.jetzt ?? (() => new Date()))();
  const dbs = new Map();
  const db = (m) => { if (!dbs.has(m)) dbs.set(m, new ModuleDb({ url: opt.ziel.modulUrl, module: m, moduleSecret: opt.ziel.moduleSecret, poolSize: 1 })); return dbs.get(m); };
  const quelle = new pg.Client({ connectionString: opt.quelleUrl });
  const bericht = { quelleReadOnly: false, schritte: {} };
  const schritt = (name) => (bericht.schritte[name] = new Zaehler());
  await quelle.connect();
  try {
    await quelle.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    bericht.quelleReadOnly = (await quelle.query("SHOW transaction_read_only")).rows[0].transaction_read_only === "on";
    const lies = async (sql, p = []) => (await quelle.query(sql, p)).rows;

    // ---- konto ----
    const z = schritt("konto");
    const users = await lies("SELECT id, email, password_hash, role, created_at, deleted_at, pseudonymized_at FROM users ORDER BY created_at, id");
    const nicks = new Map((await lies("SELECT user_id, nickname FROM profiles")).map((r) => [r.user_id, r.nickname]));
    z.gelesen = users.length;
    const konten = new Map();
    const mails = new Set();
    let kaputt = 0;
    for (const u of users) {
      if (u.deleted_at || u.pseudonymized_at) { z.skip("gelöscht oder pseudonymisiert"); continue; }
      const mail = entschluesseleMail(u.email, opt.schluessel);
      if (!mail) { kaputt++; continue; }
      if (mails.has(mail)) { z.skip("Mail doppelt"); continue; }
      mails.add(mail);
      konten.set(u.id, { id: u.id, mail, name: BEGRENZE(nicks.get(u.id) ?? "", 100), rolle: u.role === "owner" ? "owner" : u.role === "admin" ? "admin" : "mitglied", erstellt: u.created_at, passwort: null });
    }
    // Vor dem ersten Schreiben: ein falscher Schlüssel bricht alles ab. Die Meldung nennt nur die Zahl.
    if (kaputt) throw new Error(`${kaputt} von ${users.length} Konten: Mail nicht entschlüsselbar (APP_ENCRYPTION_KEY falsch?). Nichts geschrieben.`);
    const hash = opt.demoPasswort ? await hashePasswort(opt.demoPasswort) : null;
    await db("konto").tx(null, async (c) => {
      const rechteAktiv = (liste) => liste.filter((r) => aktiv.has(r.split(".")[0]));
      for (const [name, rechte] of [["mitglied", rechteAktiv(MITGLIED_RECHTE)], ["admin", rechteAktiv(ADMIN_RECHTE)]]) {
        await c.query("INSERT INTO rollen (name, rechte) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING", [name, rechte]);
      }
      for (const k of konten.values()) {
        const r = await c.query(
          "INSERT INTO nutzer (id, email, name, passwort, erstellt) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [k.id, k.mail, k.name, hash, k.erstellt]);
        z.geschrieben += r.rowCount ?? 0;
        if (!r.rowCount) z.skip("schon vorhanden");
        await c.query(
          "INSERT INTO nutzer_rollen (nutzer_id, rolle) SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM nutzer WHERE id = $1) ON CONFLICT DO NOTHING", [k.id, k.rolle]);
      }
    });
    const ids = new Set(konten.keys());

    // ---- profil ----
    const profile = await lies("SELECT user_id, nickname, bio, show_bio, city, is_published, updated_at FROM profiles");
    if (aktiv.has("profil")) {
      const p = schritt("profil");
      p.gelesen = profile.length;
      const sicht = opt.tenant.module.profil?.sichtbarkeit ?? "angemeldet";
      await db("profil").tx(null, async (c) => {
        for (const r of profile) {
          if (!ids.has(r.user_id)) { p.skip("Konto nicht übernommen"); continue; }
          const name = r.nickname.trim();
          const felder = r.show_bio && r.bio?.trim() ? { ueber_mich: BEGRENZE(r.bio.trim(), 2000) } : {};
          const sichtbarkeit = r.is_published ? sicht : "privat";
          const e = await c.query(
            "INSERT INTO profile (user_id, anzeigename, felder, sichtbarkeit, geaendert) VALUES ($1, $2, $3::jsonb, $4, $5) ON CONFLICT (user_id) DO NOTHING",
            [r.user_id, name, JSON.stringify(felder), sichtbarkeit, r.updated_at]);
          if (!e.rowCount) { p.skip("schon vorhanden"); continue; }
          p.geschrieben++;
          await c.query("SELECT kernel.sende_event('profil.geaendert', $1::jsonb)", [JSON.stringify({ id: r.user_id, anzeigename: name, bildMedienId: null, sichtbarkeit })]);
        }
      });
    }

    // ---- matching.standort (nur mit orte-Daten und eindeutigem Namen) ----
    if (aktiv.has("matching") && aktiv.has("orte")) {
      const s = schritt("standort");
      s.gelesen = profile.length;
      const orte = new Map();
      await db("orte").tx(null, async (c) => {
        for (const name of new Set(profile.map((r) => r.city).filter(Boolean))) {
          const { rows } = await c.query("SELECT id FROM ort WHERE name = $1 LIMIT 2", [name]);
          if (rows.length === 1) orte.set(name, rows[0].id);
        }
      });
      await db("matching").tx(null, async (c) => {
        for (const r of profile) {
          if (!ids.has(r.user_id)) { s.skip("Konto nicht übernommen"); continue; }
          const ort = r.city ? orte.get(r.city) : undefined;
          if (ort === undefined) { s.skip("Ort unbekannt oder nicht eindeutig"); continue; }
          const e = await c.query("INSERT INTO standort (user_id, ort_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING", [r.user_id, ort]);
          s.geschrieben += e.rowCount ?? 0;
        }
      });
    }

    // ---- chat ----
    if (aktiv.has("chat")) {
      const k = schritt("chat");
      const convs = await lies("SELECT id, user_a_id, user_b_id, status, created_at, last_message_at, purged_at, deleted_at_a, deleted_at_b FROM conversations ORDER BY created_at, id");
      const msgs = await lies("SELECT id, conversation_id, sender_id, content, media_id, is_deleted, sent_at, deleted_at, purged_at FROM messages ORDER BY sent_at, id");
      k.gelesen = convs.length;
      const nachConv = Map.groupBy(msgs, (m) => m.conversation_id);
      const m = schritt("nachrichten");
      m.gelesen = msgs.length;
      await db("chat").tx(null, async (c) => {
        for (const v of convs) {
          const ms = nachConv.get(v.id) ?? [];
          if (v.status !== "active" || v.purged_at) { k.skip("nicht aktiv oder bereinigt"); m.skip("Unterhaltung übersprungen", ms.length); continue; }
          if (!ids.has(v.user_a_id) || !ids.has(v.user_b_id)) { k.skip("Konto nicht übernommen"); m.skip("Unterhaltung übersprungen", ms.length); continue; }
          const teil = [[v.user_a_id, v.deleted_at_a], [v.user_b_id, v.deleted_at_b]].filter(([, weg]) => !weg).map(([id]) => id);
          if (!teil.length) { k.skip("beide Seiten gelöscht"); m.skip("Unterhaltung übersprungen", ms.length); continue; }
          const schluessel = [v.user_a_id, v.user_b_id].sort().join(":");
          const e = await c.query(
            "INSERT INTO unterhaltungen (id, art, direkt_schluessel, erstellt_von, erstellt, letzte_nachricht) VALUES ($1, 'direkt', $2, $3, $4, $5) ON CONFLICT DO NOTHING",
            [v.id, schluessel, v.user_a_id, v.created_at, v.last_message_at]);
          k.geschrieben += e.rowCount ?? 0;
          if (!e.rowCount) k.skip("schon vorhanden");
          const da = await c.query("SELECT 1 FROM unterhaltungen WHERE id = $1", [v.id]);
          if (!da.rowCount) { m.skip("Unterhaltung übersprungen", ms.length); continue; }
          for (const t of teil) await c.query("INSERT INTO teilnehmer (unterhaltung_id, user_id, beigetreten) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [v.id, t, v.created_at]);
          for (const n of ms) {
            if (n.purged_at || !ids.has(n.sender_id)) { m.skip("bereinigt oder Absender nicht übernommen"); continue; }
            const text = n.is_deleted ? null : (n.content ?? "").trim() || null;
            if (!n.is_deleted && !text) { m.skip("nur Bild oder Audio (Medien nicht übernommen)"); continue; }
            const r = await c.query(
              "INSERT INTO nachrichten (id, unterhaltung_id, absender_id, inhalt, gesendet, geloescht) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
              [n.id, v.id, n.sender_id, text && BEGRENZE(text, 10000), n.sent_at, n.is_deleted ? (n.deleted_at ?? n.sent_at) : null]);
            m.geschrieben += r.rowCount ?? 0;
          }
        }
      });
    }

    // ---- board ----
    if (aktiv.has("board")) {
      const b = schritt("board");
      const posts = await lies("SELECT id, author_id, kind, title, body, street, visibility, expires_at, created_at, deleted_at FROM board_posts ORDER BY created_at, id");
      const consents = new Set((await lies("SELECT user_id FROM board_public_consents")).map((r) => r.user_id));
      b.gelesen = posts.length;
      await db("board").tx(null, async (c) => {
        for (const p of posts) {
          if (p.deleted_at) { b.skip("gelöscht"); continue; }
          if (new Date(p.expires_at) <= jetzt) { b.skip("abgelaufen"); continue; }
          if (!ids.has(p.author_id)) { b.skip("Konto nicht übernommen"); continue; }
          const oeffentlich = p.visibility === "public" && consents.has(p.author_id);
          if (oeffentlich) await c.query("INSERT INTO zustimmungen (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [p.author_id]);
          const r = await c.query(
            "INSERT INTO beitraege (id, user_id, kategorie, titel, text, strasse, sichtbarkeit, laeuft_ab, erstellt) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING",
            [p.id, p.author_id, ART[p.kind] ?? "suche", BEGRENZE(p.title.trim(), 80), BEGRENZE(p.body, 1000), p.street ? BEGRENZE(p.street, 80) : null,
              oeffentlich ? "oeffentlich" : "angemeldet", p.expires_at, p.created_at]);
          b.geschrieben += r.rowCount ?? 0;
          if (!r.rowCount) b.skip("schon vorhanden");
        }
      });
    }

    // ---- matching ----
    if (aktiv.has("matching")) {
      const s = schritt("swipes");
      const t = schritt("treffer");
      const swipes = await lies("SELECT swiper_id, swiped_id, action, swiped_at FROM swipes ORDER BY swiped_at");
      const matches = await lies("SELECT id, user_a_id, user_b_id, created_at FROM matches ORDER BY created_at, id");
      s.gelesen = swipes.length;
      t.gelesen = matches.length;
      await db("matching").tx(null, async (c) => {
        for (const w of swipes) {
          if (!ids.has(w.swiper_id) || !ids.has(w.swiped_id) || w.swiper_id === w.swiped_id) { s.skip("Konto nicht übernommen"); continue; }
          const r = await c.query("INSERT INTO swipes (user_id, ziel_id, aktion, zeit) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [w.swiper_id, w.swiped_id, w.action, w.swiped_at]);
          s.geschrieben += r.rowCount ?? 0;
        }
        for (const m of matches) {
          if (!ids.has(m.user_a_id) || !ids.has(m.user_b_id)) { t.skip("Konto nicht übernommen"); continue; }
          const [a, b] = [m.user_a_id, m.user_b_id].sort();
          const r = await c.query("INSERT INTO treffer (id, user_a, user_b, erstellt) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [m.id, a, b, m.created_at]);
          t.geschrieben += r.rowCount ?? 0;
        }
      });
    }

    // ---- moderation ----
    if (aktiv.has("moderation")) {
      const r = schritt("meldungen");
      const sp = schritt("sperren");
      const reports = await lies("SELECT id, reporter_id, reported_user_id, message_id, reason, description, status, created_at FROM reports WHERE deleted_at IS NULL ORDER BY created_at, id");
      r.gelesen = reports.length;
      await db("moderation").tx(null, async (c) => {
        for (const m of reports) {
          if (!ids.has(m.reporter_id) || !ids.has(m.reported_user_id) || m.reporter_id === m.reported_user_id) { r.skip("Konto nicht übernommen"); continue; }
          const offen = m.status === "open";
          const e = await c.query(
            `INSERT INTO meldungen (id, melder_id, gemeldet_id, quelle, inhalt_id, grund, text, status, erstellt, bearbeitet, notiz)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING`,
            [m.id, m.reporter_id, m.reported_user_id, m.message_id ? "chat" : null, m.message_id, GRUND[m.reason] ?? "sonstiges", BEGRENZE(m.description, 2000),
              offen ? "offen" : "erledigt", m.created_at, offen ? null : m.created_at, m.reason === "abuse" ? "Alter Grund: abuse" : null]);
          r.geschrieben += e.rowCount ?? 0;
        }
        const banned = await quelle.query("SELECT id, ban_reason, ban_expires_at FROM users WHERE is_banned AND deleted_at IS NULL AND pseudonymized_at IS NULL");
        sp.gelesen = banned.rowCount;
        for (const u of banned.rows) {
          if (!ids.has(u.id)) { sp.skip("Konto nicht übernommen"); continue; }
          if (u.ban_expires_at && new Date(u.ban_expires_at) <= jetzt) { sp.skip("abgelaufen"); continue; }
          const aktiv_ = await c.query("SELECT 1 FROM sperren WHERE user_id = $1 AND aufgehoben IS NULL AND (bis IS NULL OR bis > now())", [u.id]);
          if (aktiv_.rowCount) { sp.skip("schon vorhanden"); continue; }
          await c.query("INSERT INTO sperren (user_id, grund, bis) VALUES ($1, $2, $3)", [u.id, BEGRENZE(u.ban_reason || "übernommen aus altem System", 500), u.ban_expires_at]);
          await c.query("SELECT kernel.sende_event('moderation.gesperrt', $1::jsonb)", [JSON.stringify({ id: u.id, bis: u.ban_expires_at ? new Date(u.ban_expires_at).toISOString() : null, automatisch: false })]);
          sp.geschrieben++;
        }
      });
    }

    // ---- support ----
    if (aktiv.has("support")) {
      const s = schritt("support");
      const tickets = await lies("SELECT id, type, status, user_id, context, created_at, updated_at FROM admin_tickets ORDER BY created_at, id");
      s.gelesen = tickets.length;
      await db("support").tx(null, async (c) => {
        for (const t of tickets) {
          if (t.type !== "support_request") { s.skip("keine Support-Anfrage"); continue; }
          const text = BEGRENZE(String(t.context?.message ?? "").trim(), 5000);
          const mail = String(t.context?.email ?? konten.get(t.user_id)?.mail ?? "").trim().toLowerCase();
          if (!text || mail.length < 3 || mail.length > 254) { s.skip("Text oder Mail fehlt"); continue; }
          const zu = t.status !== "open";
          const e = await c.query(
            `INSERT INTO tickets (id, user_id, email, kategorie, betreff, status, erstellt, geaendert, geschlossen) VALUES ($1, $2, $3, 'sonstiges', 'Support-Anfrage', $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
            [t.id, ids.has(t.user_id) ? t.user_id : null, mail, zu ? "geschlossen" : "offen", t.created_at, t.updated_at, zu ? t.updated_at : null]);
          if (!e.rowCount) { s.skip("schon vorhanden"); continue; }
          await c.query("INSERT INTO nachrichten (ticket_id, von, vom_team, text, erstellt) VALUES ($1, $2, false, $3, $4)", [t.id, ids.has(t.user_id) ? t.user_id : null, text, t.created_at]);
          s.geschrieben++;
        }
      });
    }
    await quelle.query("COMMIT");
  } finally {
    await quelle.end().catch(() => {});
    await Promise.all([...dbs.values()].map((d) => d.end().catch(() => {})));
  }
  return bericht;
}

/** Bericht als Text: je Schritt gelesen/geschrieben und übersprungen mit Grund. */
export function berichtText(b) {
  return Object.entries(b.schritte).map(([n, s]) => {
    const skip = Object.entries(s.uebersprungen).map(([g, c]) => `${c}× ${g}`).join(", ");
    return `${n}: ${s.gelesen} gelesen, ${s.geschrieben} geschrieben${skip ? `, übersprungen: ${skip}` : ""}`;
  }).join("\n");
}
