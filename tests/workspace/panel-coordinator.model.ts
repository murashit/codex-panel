import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../support/event-orders";
import type { OracleDefinition } from "../support/oracle-definition";

export type History =
  | { kind: "repair"; order: readonly ("first" | "second" | "repair")[] }
  | { kind: "focus"; order: readonly ("activate" | "reveal" | "replace")[] };
export function expectedHistory(history: History): { checkpoint: string; value: unknown }[][] {
  if (history.kind === "focus") return [[{ checkpoint: "focused", value: [Number(history.order.at(-1) === "replace"), 0] }]];
  const eligible = history.order.slice(0, history.order.indexOf("repair"));
  const owners = eligible.length === 1 ? eligible : ["first", "second"];
  return owners.map((owner) => [
    { checkpoint: "owners", value: [owner] },
    { checkpoint: "repair again", value: [[owner], 1] },
  ]);
}

const schedules: History[] = [
  ...eventOrders("first", "second", "repair").map(({ order }) => ({ kind: "repair" as const, order })),
  ...eventOrders("activate", "reveal", "replace").map(({ order }) => ({ kind: "focus" as const, order })),
];

export const definition = {
  id: "workspace.panel-lifetime",
  law: {
    statement:
      "Workspace repair retains exactly one persistent owner. Focus is delivered only to the original panel after activation and reveal.",
    authority: "docs/design.md — independent working surfaces",
    limits: "All six orders of materialization and repair and all six orders of activation, reveal and replacement.",
  },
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
          return { ...entry, value: [[Array.isArray(firstOwner) && firstOwner[0] === "first" ? "second" : "first"], 1] };
        }),
    },
  ],
} satisfies OracleDefinition<History, ReturnType<typeof expectedHistory>>;
