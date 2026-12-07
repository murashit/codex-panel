import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedRpc({ order }: { order: readonly string[] }) {
  const first = order[0];
  const outcome =
    first === "reply"
      ? ["fulfilled", { dataBase64: "ZmlsZQ==" }]
      : ["rejected", first === "deadline" ? "Codex app-server request timed out: fs/readFile" : "Codex app-server disconnected."];
  return [outcome, order.indexOf("reply") < order.indexOf("disconnect") ? ["orphan"] : [], 0];
}

export const definition = {
  id: "rpc.request-settlement",
  law: {
    statement:
      "The first reply, deadline, or disconnect settles the caller. Only repeated replies on a live transport are reported as orphans.",
    authority: "JSON-RPC client response and transport lifetime contract",
    limits: "One request with a repeated reply and all six orderings.",
  },
  histories: eventOrders("reply", "deadline", "disconnect"),
  model: expectedRpc,
  check: (_, trace, expected) => differs("settled", "rpc", trace, [{ checkpoint: "settled", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "late reply wins after settlement",
      law: "rpc",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: [["rejected", "late"], [], 0] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedRpc>[0]>;
