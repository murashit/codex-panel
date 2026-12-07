import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedRpc({ order }: { order: readonly string[] }) {
  const first = order[0];
  const outcome =
    first === "reply" ? ["fulfilled", { dataBase64: "ZmlsZQ==" }] : ["rejected", first === "deadline" ? "timeout" : "disconnected"];
  return [
    { checkpoint: "before disconnect", value: true },
    { checkpoint: "settled", value: [outcome, order.indexOf("reply") < order.indexOf("disconnect") ? ["orphan"] : [], "disconnected"] },
  ];
}

export const definition = {
  id: "rpc.request-settlement",
  law: {
    statement:
      "The first reply, deadline, or disconnect settles the caller. Only repeated replies on a live transport are reported as orphans.",
    authority: "JSON-RPC client response and transport lifetime contract",
    limits:
      "One request with a 10 ms deadline, a repeated reply, and an unrelated request pending until disconnect. Events begin at 9 ms and cover all six orderings.",
  },
  histories: eventOrders("reply", "deadline", "disconnect"),
  model: expectedRpc,
  check: (_, trace, expected) => differs("settled", "rpc", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a reply before its deadline is rejected as timed out",
      law: "rpc",
      history: { enumerated: 0 },
      corrupt: (trace) => [...trace.slice(0, 1), { checkpoint: "settled", value: [["rejected", "timeout"], ["orphan"], "disconnected"] }],
    },
    {
      name: "a late reply overrides the timeout",
      law: "rpc",
      history: { enumerated: 2 },
      corrupt: (trace) => [
        ...trace.slice(0, 1),
        { checkpoint: "settled", value: [["fulfilled", { dataBase64: "ZmlsZQ==" }], ["orphan"], "disconnected"] },
      ],
    },
    {
      name: "replayed response settles the unrelated caller before disconnect",
      law: "rpc",
      history: { enumerated: 0 },
      corrupt: (trace) => [{ checkpoint: "before disconnect", value: false }, ...trace.slice(1)],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedRpc>[0]>;
