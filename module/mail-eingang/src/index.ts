import { join } from "node:path";
import { z } from "zod";
import { defineModul } from "@mylib/kernel";
import { abholen } from "./abholen";
import { MailEingangConfig } from "./config";
import { AntwortDaten } from "./freigabe";
import { einstufen, QUELLE } from "./einstufen";
import { routen } from "./routen";
import { db, type Ctx } from "./kontext";
import { ImapPostfach, type Postfach } from "./postfach";

/**
 * Modul `mail-eingang`: Postfach per IMAP lesen (nur lesend), einstufen lassen, Antwort-Entwürfe, Freigabe vor dem Senden
 * (Handoff docs/kernel/module/mail-eingang.md, Plan docs/plan/status/N-mail-eingang.md).
 * Herkunft: neu, Vorlage instantJobbot; IMAP-Idee aus Reusable imap-postfach-nur-lesend (imapflow 2.15.0, MIT).
 * Gesendet wird nur über die Kernel-Outbox (`ctx.mail`), nie über ein eigenes SMTP.
 */
export { MailEingangConfig } from "./config";

const Id = z.object({ id: z.uuid() }).strict();
const EntwurfEvent = z.object({ id: z.uuid(), mail: z.uuid() }).strict();
// Vertrag von automation (`automation.aktion`): die Aktion wird nur gespeichert und angezeigt, was sie bewirkt, legt die Spec nicht fest.
const AktionEin = z.object({ lauf: z.uuid(), quelle: z.string(), ref: z.string(), kategorie: z.string(), aktion: z.string().max(60) });

/** Idempotent per UPDATE: andere Quellen und unbekannte Mails ändern nichts. */
async function beiAktion(daten: unknown, ctx: Ctx): Promise<void> {
  const a = AktionEin.parse(daten);
  if (a.quelle !== QUELLE || !z.uuid().safeParse(a.ref).success) return;
  await db(ctx).tx(null, (c) => c.query("UPDATE received_mails SET aktion = $2 WHERE id = $1", [a.ref, a.aktion]));
}

export interface MailEingangOptionen {
  /** Test-Ersatz für das Postfach. Ohne: IMAP aus Config und Secrets. */
  readonly postfach?: (ctx: Ctx) => Postfach;
}

export function mailEingangModul(opt: MailEingangOptionen = {}) {
  const postfach = opt.postfach ?? ((ctx: Ctx) => new ImapPostfach({
    ...ctx.config.imap, user: ctx.secrets.MAIL_EINGANG_IMAP_USER ?? "", pass: ctx.secrets.MAIL_EINGANG_IMAP_PASS ?? "",
  }));

  return defineModul({
    name: "mail-eingang",
    version: "0.1.0",
    zweck: "Postfach per IMAP lesen, einstufen lassen, Antwort-Entwürfe, Freigabe vor Senden.",
    status: "live",
    bedarf: { ramMb: 30, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
    braucht: ["automation"],
    nutzt: [],
    config: MailEingangConfig,
    rechte: ["mail-eingang.lesen", "mail-eingang.freigeben"],
    routen: (ctx) => routen(ctx as Ctx),
    migrationen: join(__dirname, "..", "sql"),
    ui: { admin: "./ui/admin", navigation: [{ label: "Posteingang", pfad: "/admin/mail-eingang", recht: "mail-eingang.lesen" }] },
    secrets: ["MAIL_EINGANG_IMAP_USER", "MAIL_EINGANG_IMAP_PASS"],
    events: {
      sendet: { "mail-eingang.eingegangen": Id, "mail-eingang.entwurf_erstellt": EntwurfEvent },
      hoert: { "automation.aktion": (daten, ctx) => beiAktion(daten, ctx as Ctx) },
    },
    jobs: {
      // Takt */5 ist ein technischer Vorschlag (Manifest-Cron ist statisch), Saos bestätigt oder ändert.
      abholen: { cron: "*/5 * * * *", policy: "singleton", handler: async (_d, c) => {
          // Erst abholen, dann einstufen im selben Lauf: ctx.jobs.senden ist nicht transaktional, eine zweite Queue brächte nichts.
          // Ist das Postfach nicht erreichbar, werden schon gespeicherte `neu`-Mails trotzdem eingestuft; der Fehler zählt danach.
          let fehler: unknown;
          try { await abholen(c as Ctx, postfach(c as Ctx)); } catch (e) { fehler = e; }
          await einstufen(c as Ctx);
          if (fehler) throw fehler;
        },
      },
      aufraeumen: {
        // Nur mit gesetzter Frist (`aufbewahrungTage`, Saos-Wert). Ohne Wert bleibt alles, bis ein Admin löscht. Entwürfe gehen per CASCADE mit.
        cron: "53 4 * * *",
        handler: async (_d, c0) => {
          const ctx = c0 as Ctx;
          const tage = ctx.config.aufbewahrungTage;
          if (tage === null) return;
          await db(ctx).tx(null, async (c) => {
            const r = await c.query("DELETE FROM received_mails WHERE erstellt < now() - make_interval(days => $1)", [tage]);
            if (r.rowCount) await ctx.audit.log(c, { aktion: "abgelaufene_geloescht", details: { anzahl: r.rowCount } });
          });
        },
      },
    },
    // Antwort an den Absender. Kernel-Mail kennt für Vorlagen nur List-Unsubscribe-Header: kein In-Reply-To, References oder Reply-To,
    // und der Absender ist KERNEL_MAIL_VON (siehe Status-Datei, Offen). `sensibel`: der Antworttext wird nach dem Versand geschwärzt.
    mails: {
      antwort: {
        daten: AntwortDaten,
        sensibel: true,
        erstelle: (d: z.output<typeof AntwortDaten>, ctx) => {
          const b = ctx.mail.bausteine;
          return {
            betreff: d.betreff,
            ...ctx.mail.layout({
              titel: d.betreff,
              vorschau: d.text.slice(0, 80),
              grund: "Du bekommst diese Mail als Antwort auf deine Nachricht an uns.",
              inhalt: d.text.split(/\n{2,}/).filter((a) => a.trim()).map((a) => b.absatz(a.trim())),
            }),
          };
        },
      },
    },
    // Das Manifest ist statisch: die wirksame Frist steht in der Config (`aufbewahrungTage`, ohne Wert bis zur Löschung).
    daten: [
      { tabelle: "received_mails", personenbezug: ["Absender", "Betreff", "Text"], zweck: "Bearbeitung eingehender Mails", aufbewahrung: "bis-loeschung" },
      { tabelle: "outgoing_drafts", personenbezug: ["Empfänger", "Antworttext"], zweck: "Antwort auf eingehende Mails", aufbewahrung: "bis-loeschung" },
    ],
    // Absender sind Dritte ohne Nutzer-ID (wie bei automation/llm): nichts, was einer angemeldeten Person zuzuordnen wäre.
    // Löschen einzelner Mails: Admin-Route oder Frist `aufbewahrungTage`.
    export: async () => [],
    loeschen: async () => {},
    // Nur Dry-Run: Tabellen lesen, Port da, Postfach öffnen (nur lesend) und schließen. Kein Abholen, kein Einstufen, keine Mail.
    smoke: async (c) => {
      const ctx = c as Ctx;
      if (!ctx.ports.automation?.ausloesen) throw new Error("Port automation.ausloesen fehlt");
      await ctx.db?.tx(null, async (cl) => {
        for (const t of ["postfach_stand", "received_mails", "outgoing_drafts"]) await cl.query(`SELECT 1 FROM ${t} LIMIT 1`);
      });
      const offen = await postfach(ctx).oeffne();
      await offen.schliesse();
    },
  });
}

export default mailEingangModul();
