import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Result delivery requires both an accepted start and completion before abort. Settlement disconnects exactly once and suppresses late progress.",
  authority:
    "In one test history the driver delivers [completion](../src/generated/app-server/v2/TurnCompletedNotification.ts) before the [start reply](../src/generated/app-server/v2/TurnStartResponse.ts). Aborting in between must prevent delivery of the cancelled result.",
  limits: "All six delivery orders for one turn.",
};

export function expectedOutcome({ order }: { order: readonly string[] }) {
  const progress = ["reasoning-activity", "starting preview"];
  return [
    { checkpoint: "start requested", value: true },
    ...order.map((checkpoint, index) => {
      const delivered = order.slice(0, index + 1);
      const success = order.at(-1) === "abort" && delivered.includes("reply") && delivered.includes("completion");
      const cancelled = !success && delivered.includes("abort");
      const outcome = success
        ? ["fulfilled", '{"ok":true}']
        : cancelled
          ? ["rejected", "Ephemeral structured turn cancelled."]
          : ["pending"];
      if (!delivered.includes("completion") && !delivered.includes("abort")) progress.push("working preview");
      return { checkpoint, value: { outcome, progress: [...progress], disconnects: success || cancelled ? 1 : 0 } };
    }),
  ];
}

export const definition = {
  id: "rpc.structured-turn-settlement",
  law,
  histories: eventOrders("reply", "completion", "abort"),
  model: expectedOutcome,
  check: (_, trace, expected) => differs("settled", "settlement", trace, expected) ?? pass,
  calibrations: [
    {
      name: "double disconnect",
      law: "settlement",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v, index) => (index === t.length - 1 ? { ...v, value: { ...(v.value as object), disconnects: 2 } } : v)),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedOutcome>[0]>;
