export type TitleHistory = "keep manual" | "clear by rename" | "clear by upsert";

export function expectedRenames(history: TitleHistory) {
  const idle = { generations: 0, writes: [] };
  return [
    { checkpoint: "named", value: idle },
    { checkpoint: "archived", value: idle },
    { checkpoint: "restored", value: history === "keep manual" ? idle : { generations: 1, writes: [["thread", "Generated"]] } },
  ];
}
