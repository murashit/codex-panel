export type History =
  | { kind: "repair"; order: readonly ("first" | "second" | "repair")[] }
  | { kind: "focus"; order: readonly ("activate" | "reveal" | "replace")[] };
export function expectedHistory(history: History) {
  if (history.kind === "focus") return [{ checkpoint: "focused", value: [Number(history.order.at(-1) === "replace"), 0] }];
  const eligible = history.order.slice(0, history.order.indexOf("repair"));
  const owner = eligible.length === 1 ? eligible[0] : "first";
  return [
    { checkpoint: "owners", value: [owner] },
    { checkpoint: "repair again", value: [[owner], 1] },
  ];
}
