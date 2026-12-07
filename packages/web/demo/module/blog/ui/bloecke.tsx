import type { BlockDef } from "@mylib/web";

export const bloecke: BlockDef[] = [
  { typ: "blog.zitat", titel: "Zitat", ansicht: ({ daten }: { daten: { text: string } }) => <blockquote>{daten.text}</blockquote> },
  { typ: "blog.kaputt", titel: "Kaputt (Test)", ansicht: () => { throw new Error("absichtlich"); } },
];
