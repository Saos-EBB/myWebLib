import { Link, type SeiteDef } from "@mylib/web";

export const seiten: SeiteDef[] = [
  { pfad: "/blog", ansicht: () => <><h1>Blog</h1><Link href="/blog/hallo">Hallo</Link></> },
  { pfad: "/blog/:slug", ansicht: ({ params }) => <h1>Beitrag {params.slug}</h1> },
];
