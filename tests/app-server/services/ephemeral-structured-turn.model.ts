import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedOutcome({ order }: { order: readonly string[] }) {
  return {
    outcome: order.at(-1) === "abort" ? ["fulfilled", '{"ok":true}'] : ["rejected", "Ephemeral structured turn cancelled."],
    progress: [],
    disconnects: 1,
  };
}

export const definition = {
  id: "rpc.structured-turn-settlement",
  law: {
    statement:
      "Result delivery requires both an accepted start and completion before abort. Settlement disconnects exactly once and suppresses late progress.",
    authority: "Ephemeral structured turn port contract",
    limits: "All six delivery orders for one turn.",
  },
  histories: eventOrders("reply", "completion", "abort"),
  model: expectedOutcome,
  check: (_, trace, expected) => differs("settled", "settlement", trace, [{ checkpoint: "settled", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "double disconnect",
      law: "settlement",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => ({ ...v, value: { ...(v.value as object), disconnects: 2 } })),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedOutcome>[0]>;
