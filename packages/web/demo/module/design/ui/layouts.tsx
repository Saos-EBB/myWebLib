import type { LayoutDef } from "@mylib/web";

// Navigation links, Inhalt rechts; Abstände nur aus Tokens.
export const layouts: LayoutDef[] = [{
  name: "design.seitlich", titel: "Navigation links",
  rahmen: ({ navigation, children }) => (
    <div className="design-seitlich" style={{ display: "grid", gridTemplateColumns: "14rem 1fr", gap: "var(--s4)" }}>
      <aside>{navigation}</aside>
      <main>{children}</main>
    </div>
  ),
}];
