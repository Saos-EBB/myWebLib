import type { HTMLAttributes } from "react";

/** Fläche mit Rahmen und Abstand. */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`mylib-card${className ? ` ${className}` : ""}`} {...rest} />;
}
