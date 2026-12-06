type Step = "first reply" | "second reply" | "fact" | "rename" | "pin";
export type History = {
  second: string;
  target: string;
  fact: "archive" | "rename" | "clear" | "pin" | "unpin";
  duringFirstReply?: boolean;
  order: readonly Step[];
};

export function expectedCatalog({ second, target, fact, order, duringFirstReply }: History) {
  const visible = new Set(["a", "b"]);
  const replied = new Set<string>();
  const confirmed = new Set<History["fact"]>();
  return order.flatMap((step) => {
    const publishing = step === "first reply" ? "a" : step === "second reply" ? second : null;
    if (publishing) replied.add(publishing);
    if (step === "fact" || step === "rename" || step === "pin" || (duringFirstReply && step === "first reply")) {
      const change = step === "rename" || step === "pin" ? step : fact;
      confirmed.add(change);
      if (change === "archive") visible.delete(target);
    }
    const rows = [...visible].map((id) => {
      let name: string | null = replied.has(id) ? "resumed" : "listed";
      if (id === target && confirmed.has("rename")) name = "confirmed";
      if (id === target && confirmed.has("clear")) name = null;
      const pinned = id === target && (confirmed.has("pin") || (fact === "unpin" && !confirmed.has("unpin")));
      return [id, name, pinned];
    });
    return [
      ...(publishing ? [{ checkpoint: "publication", value: rows.find(([id]) => id === publishing) ?? null }] : []),
      { checkpoint: step, value: rows },
    ];
  });
}
