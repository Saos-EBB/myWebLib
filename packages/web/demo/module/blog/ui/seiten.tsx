import { Link, type SeiteDef } from "@mylib/web";

export const seiten: SeiteDef[] = [
  { pfad: "/blog", oeffentlich: true, ansicht: () => <><h1>Blog</h1><Link href="/blog/hallo">Hallo</Link></> },
  { pfad: "/blog/neu", recht: "blog.schreiben", ansicht: () => <h1>Neuer Beitrag</h1> },
  { pfad: "/blog/:slug", oeffentlich: true, ansicht: ({ params }) => <h1>Beitrag {params.slug}</h1> },
];
