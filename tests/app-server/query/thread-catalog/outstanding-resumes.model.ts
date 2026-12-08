// A resume reports an earlier snapshot. Track confirmed changes separately per field so a late name cannot
// undo a pin or hide a different thread.
import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../../support/event-orders";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "A confirmed name or pin change supersedes that field in later resume replies. Archived threads stay removed and other threads still publish.",
  authority: "docs/design.md — Which state wins; cbcd8366.",
  limits: "Two outstanding reads and up to two later facts, including a fact delivered during publication, two thread IDs.",
};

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

export const ids = ["a", "b"] as const;

const facts = ["archive", "rename", "clear", "pin", "unpin"] as const;

const histories: History[] = facts.flatMap((fact) =>
  ids.flatMap((second) =>
    ids.flatMap((target) => eventOrders("first reply", "second reply", "fact").map(({ order }) => ({ second, target, fact, order }))),
  ),
);

for (const fact of ["rename", "pin", "archive"] as const) {
  histories.push({ second: "b", target: "a", fact, order: ["first reply", "second reply"], duringFirstReply: true });
}

histories.push(
  { second: "a", target: "a", fact: "rename", order: ["fact", "pin", "first reply", "second reply"] },
  { second: "a", target: "a", fact: "pin", order: ["fact", "rename", "first reply", "second reply"] },
);

export const definition = {
  id: "catalog.outstanding-resumes",
  law,
  histories,
  label: ({ second, target, fact, order, duringFirstReply }: History) =>
    [fact, second, target, ...(duringFirstReply ? ["during publication"] : []), ...order].join("/"),
  model: expectedCatalog,
  check: (_, trace, expected) => differs("visible catalog", "confirmed facts", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late reply clears a confirmed pin",
      law: "confirmed facts",
      history: {
        enumerated: histories.findIndex((h) => h.fact === "pin" && h.second === "a" && h.target === "a" && h.order[0] === "fact"),
      },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "first reply"
            ? {
                ...entry,
                value: [
                  ["a", "resumed", false],
                  ["b", "listed", false],
                ],
              }
            : entry,
        ),
    },
    {
      name: "caller receives the previous pin while the catalog is correct",
      law: "confirmed facts",
      history: { enumerated: histories.findIndex((h) => h.fact === "pin" && h.duringFirstReply) },
      corrupt: (trace) => trace.map((entry, index) => (index === 0 ? { ...entry, value: ["a", "resumed", false] } : entry)),
    },
    {
      name: "archived row resurrected",
      law: "confirmed facts",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "fact"
            ? {
                ...entry,
                value: [
                  ["a", "resumed", false],
                  ["b", "listed", false],
                ],
              }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
