import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../../support/event-orders";
import type { OracleDefinition } from "../../../support/oracle-definition";

export function expectedHistory({ order }: { order: readonly string[] }) {
  const done = new Set<string>();
  return order.map((event) => {
    done.add(event);
    return { checkpoint: event, value: ["a", "b"].filter((id) => done.has("rename-both") && done.has(`finish-${id}`)) };
  });
}

export const definition = {
  id: "catalog.replace",
  law: {
    statement: "Each replacement releases its own queued facts; independent publications may finish in either order.",
    authority: "docs/design.md — Which state wins",
    limits: "All six orders of two finishes and one batch renaming both children.",
  },
  histories: eventOrders("finish-a", "finish-b", "rename-both"),
  model: expectedHistory,
  check: (_, trace, expected) => differs("published", "replacement", trace, expected) ?? pass,
  calibrations: [
    {
      name: "rename emitted twice",
      law: "replacement",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((item, index) => (index === t.length - 1 ? { ...item, value: ["a", "a", "b"] } : item)),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
