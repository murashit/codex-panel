import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory({ reverse, lastFirst }: { reverse: boolean; lastFirst: boolean }) {
  const first = reverse ? "b" : "a",
    second = reverse ? "a" : "b";
  return [first, lastFirst ? first : second, null].map((name) => ({
    checkpoint: "response",
    value: [name ? { answers: { note: { answers: [name] } } } : { code: -32601, unclaimed: true }],
  }));
}

export const definition = {
  id: "connection.request-routing",
  law: {
    statement: "Exactly the first claiming live panel answers an inbound request, and the context rejects unclaimed requests.",
    authority: "App-server connection lease contract",
    limits: "Two claimants, both connection orders and disconnect orders.",
  },
  histories: [true, false].flatMap((reverse) => [true, false].map((lastFirst) => ({ reverse, lastFirst }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("response", "routing", trace, expected) ?? pass,
  calibrations: [
    {
      name: "both claimants answer",
      law: "routing",
      history: { enumerated: 0 },
      corrupt: (t) =>
        t.map((item, index) =>
          index === 0 ? { ...item, value: [{ answers: { note: { answers: ["b"] } } }, { answers: { note: { answers: ["a"] } } }] } : item,
        ),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
