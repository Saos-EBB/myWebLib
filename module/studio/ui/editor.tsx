import "@puckeditor/core/puck.css";
import { Puck, type Config, type Data } from "@puckeditor/core";

/**
 * Dünne Hülle um Puck (MIT, https://github.com/puckeditor/puck): wird von admin.tsx erst beim Öffnen des Editors geladen,
 * damit der Rest der Verwaltung ohne Puck auskommt. Ohne iframe, damit die Tokens und das CSS der App im Editor gelten;
 * ohne Puck-Kopfzeile, Speichern und Freigeben stehen in der Leiste der Seite.
 */
export function PuckEditor({ config, data, beiAenderung }: { config: Config; data: Data; beiAenderung: (d: Data) => void }) {
  return <Puck config={config} data={data} onChange={beiAenderung} iframe={{ enabled: false }} overrides={{ header: () => <></> }} />;
}
