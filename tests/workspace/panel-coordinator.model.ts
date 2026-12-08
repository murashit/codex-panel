// Materialization can race workspace repair. Compare the surviving owner on both repairs, and check which
// live panel receives focus after reveal.
import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../support/event-orders";
import type { OracleDefinition } from "../support/oracle-definition";

const law = {
  statement:
    "Workspace repair retains exactly one persistent owner. Restoring the workspace reopens its saved panels while it is live. If one cannot open immediately, another is usable before the failed panel is retried. After activation and reveal the original panel receives focus unless the user has moved to another panel to type.",
  authority: "docs/design.md — independent working surfaces",
  limits:
    "All six orders of materialization and repair and all six orders of activation, reveal and replacement, plus typing in a second panel during a resume and retrying an unavailable saved panel.",
};

export type History =
  | { kind: "typing elsewhere" }
  | { kind: "replace saved layout" }
  | { kind: "restore"; closed: boolean }
  | { kind: "repair"; order: readonly ("first" | "second" | "repair")[] }
  | { kind: "focus"; order: readonly ("activate" | "reveal" | "replace")[] };
export function expectedHistory(history: History): { checkpoint: string; value: unknown }[][] {
  if (history.kind === "replace saved layout")
    return [
      [
        { checkpoint: "saved conversation", value: { title: "Codex: Saved research", thread: "research" } },
        { checkpoint: "empty saved slot", value: { title: "Codex", thread: null } },
      ],
    ];
  if (history.kind === "typing elsewhere") return [[{ checkpoint: "after loading", value: { opened: "first", typingInSecond: true } }]];
  if (history.kind === "restore") {
    if (history.closed) return [[{ checkpoint: "restored panels", value: [] }]];
    return [
      [
        { checkpoint: "use available panel before retry", value: { open: ["second"], sent: ["second"] } },
        { checkpoint: "restored panels", value: ["first", "second"] },
        { checkpoint: "use recovered panel", value: ["second", "first"] },
      ],
    ];
  }
  if (history.kind === "focus") return [[{ checkpoint: "focused", value: [Number(history.order.at(-1) === "replace"), 0] }]];
  const eligible = history.order.slice(0, history.order.indexOf("repair"));
  const owners = eligible.length === 1 ? eligible : ["first", "second"];
  return owners.map((owner) => [
    { checkpoint: "owners", value: [owner] },
    { checkpoint: "repair again", value: [owner] },
  ]);
}

const schedules: History[] = [
  ...eventOrders("first", "second", "repair").map(({ order }) => ({ kind: "repair" as const, order })),
  ...eventOrders("activate", "reveal", "replace").map(({ order }) => ({ kind: "focus" as const, order })),
  { kind: "restore", closed: false },
  { kind: "restore", closed: true },
  { kind: "typing elsewhere" },
  { kind: "replace saved layout" },
];

export const definition = {
  id: "workspace.panel-lifetime",
  law,
  histories: schedules,
  model: expectedHistory,
  check: (_, trace, alternatives) => {
    const matches = alternatives.some((expected) => !differs("trace", "workspace.panel-lifetime", trace, expected));
    return differs("valid history", "workspace.panel-lifetime", matches, true) ?? pass;
  },
  calibrations: [
    {
      name: "second repair changes ownership",
      law: "workspace.panel-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "repair again") return entry;
          const firstOwner = trace[0]?.value;
          return { ...entry, value: [Array.isArray(firstOwner) && firstOwner[0] === "first" ? "second" : "first"] };
        }),
    },
  ],
} satisfies OracleDefinition<History, ReturnType<typeof expectedHistory>>;
