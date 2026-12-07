import type { AdminSeiteDef } from "@mylib/web";

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/blog/beitraege", titel: "Beiträge", recht: "blog.verwalten", ansicht: () => <h1>Beiträge verwalten</h1> },
];
