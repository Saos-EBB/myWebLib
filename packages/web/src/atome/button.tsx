import type { ButtonHTMLAttributes } from "react";

export type ButtonVariante = "primaer" | "sekundaer" | "leise";

/** Knopf. Farben nur aus Tokens (`css/atome.css`). Standard `type="button"`, damit kein Formular aus Versehen abschickt. */
export function Button({ variante = "primaer", className, type = "button", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variante?: ButtonVariante }) {
  return <button type={type} className={`mylib-btn mylib-btn--${variante}${className ? ` ${className}` : ""}`} {...rest} />;
}
