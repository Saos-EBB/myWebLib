import { Bloecke, Link, type SeiteDef } from "@mylib/web";

export const seiten: SeiteDef[] = [
  { pfad: "/blog", oeffentlich: true, ansicht: () => <><h1>Blog</h1><Link href="/blog/hallo">Hallo</Link></> },
  { pfad: "/blog/seite", oeffentlich: true, ansicht: () => <><h1>Blockseite</h1><Bloecke liste={[
    { typ: "blog.zitat", daten: { text: "Erster Block" } },
    { typ: "blog.kaputt", daten: {} },
    { typ: "shop.banner", daten: {} },
    { typ: "blog.zitat", daten: { text: "Letzter Block" } },
  ]} /></> },
  { pfad: "/blog/neu", recht: "blog.schreiben", ansicht: () => <h1>Neuer Beitrag</h1> },
  { pfad: "/blog/:slug", oeffentlich: true, ansicht: ({ params }) => <h1>Beitrag {params.slug}</h1> },
];
