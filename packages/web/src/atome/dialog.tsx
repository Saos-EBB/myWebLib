import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * Modaler Dialog über das native `<dialog>` (`showModal`): Fokus-Falle, Escape und `::backdrop` macht der Browser.
 * `offen` steuert, `beiSchliessen` meldet Escape, Klick auf den Hintergrund und `<form method="dialog">`.
 */
export function Dialog({ offen, beiSchliessen, titel, children }: { offen: boolean; beiSchliessen: () => void; titel: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titelId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (offen && !d.open) d.showModal();
    if (!offen && d.open) d.close();
  }, [offen]);
  return (
    <dialog
      ref={ref}
      className="mylib-dialog"
      aria-labelledby={titelId}
      onClose={() => offen && beiSchliessen()}
      onClick={(e) => { if (e.target === ref.current) beiSchliessen(); }}
    >
      <h2 id={titelId}>{titel}</h2>
      {children}
    </dialog>
  );
}
