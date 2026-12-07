import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(late: boolean) {
  return [
    ...(late ? [{ checkpoint: "before subscribing", value: "" }] : []),
    { checkpoint: "delivered", value: late ? ["first", "second"] : ["", "first", "second"] },
  ];
}

export const definition = {
  id: "display.observer-lifetime",
  law: {
    statement: "A late subscriber receives the current draft and then only distinct updates until it unsubscribes.",
    authority: "Panel display subscriptions",
    limits: "Subscription before or after the first update, followed by detachment.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "display.observer-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "detached subscriber received update",
      law: "display.observer-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "delivered" && Array.isArray(entry.value) ? { ...entry, value: [...entry.value, "retired"] } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<boolean>;
