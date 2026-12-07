import type { SeiteDef } from "@mylib/web";

export const seiten: SeiteDef[] = [{ pfad: "/shop", oeffentlich: true, ansicht: () => <h1>Shop</h1> }];
