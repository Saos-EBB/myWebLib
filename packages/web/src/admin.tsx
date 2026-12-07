import { useEffect, useState, type ReactNode } from "react";
import { ApiFehler, erstelleApi, type Api } from "./api.js";
import { aktiverEintrag } from "./navigation.js";
import { hoereAlarme, verbindeEchtzeit } from "./echtzeit.js";
import { Link, useRouter, useWert } from "./react.js";
import type { AdminEintrag, AdminSeiteDef } from "./seiten.js";
import { AuditSeite, EinstellungenSeite } from "./kernel-admin.js";

/** Admin-Menü: nur Einträge, für die der Nutzer das Recht hat. */
export function sichtbareAdmin(eintraege: readonly AdminEintrag[], rechte: readonly string[]): AdminEintrag[] {
  return eintraege.filter((e) => rechte.includes(e.recht));
}

/**
 * Rahmen um alle Admin-Seiten: Menü aus den Admin-Seiten der aktiven Module (gruppiert nach Modul),
 * daneben der Inhalt. Es gibt kein Admin-Modul: jedes Modul hängt seine Seiten über `ui.admin` ein.
 * CSS: `@mylib/web/css/admin.css`.
 */
export function AdminShell({ eintraege, children, alarme = true }: { eintraege: readonly AdminEintrag[]; children: ReactNode; alarme?: boolean }) {
  const router = useRouter();
  // k08: Live-Alarme der Module (<modul>.alarm) als Toast, solange die Verwaltung offen ist. Toasts rendert die App (<Toasts />).
  useEffect(() => {
    if (!alarme || typeof EventSource === "undefined") return;
    const e = verbindeEchtzeit();
    hoereAlarme(e);
    return () => e.schliessen();
  }, [alarme]);
  const { rechte } = useWert(router.zugang);
  const { pfad } = useWert(router.ort);
  const sichtbar = sichtbareAdmin(eintraege, rechte);
  const aktiv = aktiverEintrag(sichtbar.map((e) => ({ label: e.titel, pfad: e.pfad })), pfad);
  const module = [...new Set(sichtbar.map((e) => e.modul))];
  return (
    <div className="mylib-admin">
      <nav className="mylib-admin-menue" aria-label="Verwaltung">
        {module.map((m) => (
          <section key={m}>
            <h2>{m}</h2>
            <ul>
              {sichtbar.filter((e) => e.modul === m).map((e) => (
                <li key={e.pfad}>
                  <Link href={e.pfad} aria-current={sichtbar[aktiv] === e ? "page" : undefined}>{e.titel}</Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <div className="mylib-admin-inhalt">{children}</div>
    </div>
  );
}

/** Startseite `/admin`: Übersicht oder Hinweis, wenn der Nutzer keine Admin-Seite sehen darf. */
export function AdminStart({ eintraege }: { eintraege: readonly AdminEintrag[] }) {
  const router = useRouter();
  const { rechte } = useWert(router.zugang);
  const n = sichtbareAdmin(eintraege, rechte).length;
  return n ? <h1>Verwaltung</h1> : <p>Keine Verwaltungsseiten für dieses Konto.</p>;
}

function AblaufplanSeite({ api = erstelleApi() }: { api?: Api }) {
  const [text, setText] = useState<string | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  useEffect(() => {
    const ab = new AbortController();
    api<{ markdown: string }>("/api/kernel/ablaufplan", { signal: ab.signal })
      .then((p) => setText(p.markdown))
      .catch((e: unknown) => {
        if (!ab.signal.aborted) setFehler(e instanceof ApiFehler ? e.message : "Fehler");
      });
    return () => ab.abort();
  }, [api]);
  if (fehler) return <p role="alert">{fehler}</p>;
  if (text === null) return <p>Lädt …</p>;
  return (
    <>
      <h1>Ablaufplan</h1>
      <pre className="mylib-admin-plan">{text}</pre>
    </>
  );
}

/** Admin-Seiten des Kernels selbst (k03 Ablaufplan, k09 Einstellungen, k07 Audit). Für `ladeSeiten({ festeAdmin: { kernel: kernelAdmin } })`. */
export const kernelAdmin: readonly AdminSeiteDef[] = [
  { pfad: "/admin/kernel/ablaufplan", titel: "Ablaufplan", recht: "kernel.admin", ansicht: () => <AblaufplanSeite /> },
  { pfad: "/admin/kernel/einstellungen", titel: "Einstellungen", recht: "kernel.admin", ansicht: () => <EinstellungenSeite /> },
  { pfad: "/admin/kernel/audit", titel: "Audit-Log", recht: "kernel.admin", ansicht: () => <AuditSeite /> },
];
