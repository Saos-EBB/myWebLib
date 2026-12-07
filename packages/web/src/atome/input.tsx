import { useId, type InputHTMLAttributes } from "react";

/** Eingabefeld mit Label, Hinweis und Fehler; alles per id verknüpft (`aria-describedby`, `aria-invalid`). */
export function Input({ label, hinweis, fehler, id, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hinweis?: string; fehler?: string }) {
  const eigen = useId();
  const feld = id ?? eigen;
  const beschrieben = [hinweis && `${feld}-hinweis`, fehler && `${feld}-fehler`].filter(Boolean).join(" ") || undefined;
  return (
    <div className={`mylib-feld${className ? ` ${className}` : ""}`}>
      <label htmlFor={feld}>{label}</label>
      <input id={feld} aria-invalid={fehler ? true : undefined} aria-describedby={beschrieben} {...rest} />
      {hinweis && <p id={`${feld}-hinweis`} className="mylib-feld-hinweis">{hinweis}</p>}
      {fehler && <p id={`${feld}-fehler`} className="mylib-feld-fehler" role="alert">{fehler}</p>}
    </div>
  );
}
