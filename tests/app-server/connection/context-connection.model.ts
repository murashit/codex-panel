// A request may have multiple willing handlers in a synthetic lease test, but only one may answer.
// The operation does not promise which eligible handler wins a tie.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Live panels receive logs and notifications left unhandled by the context. Exactly one willing live panel answers an inbound request, without priority among equally eligible handlers. A reply from a closed connection cannot settle a request in the replacement process, even when its ID is reused. With no claimant, command, file-change and permission approvals stay pending for Codex to replay. Other valid unclaimed requests receive a method-not-found error.",
  authority: "App-server connection lease contract",
  limits:
    "Two claimants in both connection and disconnect orders, followed by replay to a new claimant. One reconnect reuses a request ID. The outcome is fixed when zero or one handler can claim the request.",
};

type History = { reverse: boolean; lastFirst: boolean } | "process exits and one panel reconnects" | "request ID reused after reconnect";
export function expectedHistory(history: History) {
  if (history === "request ID reused after reconnect")
    return [{ checkpoint: "reply in the replacement process", value: [{ decision: "accept" }] }];
  if (history === "process exits and one panel reconnects")
    return [
      {
        checkpoint: "panels at process exit",
        value: [
          [false, false],
          [false, false],
        ],
      },
      {
        checkpoint: "delivery in replacement process",
        value: {
          connected: [true, false],
          oldDeliveries: [0, 0],
          newDeliveries: ["replacement"],
          reply: { answers: { note: { answers: ["replacement"] } } },
        },
      },
    ];
  const { reverse, lastFirst } = history;
  const first = reverse ? "b" : "a",
    second = reverse ? "a" : "b";
  const routing = [first, lastFirst ? first : second, null].flatMap((name, step) => [
    {
      checkpoint: "live panel deliveries",
      value: Object.fromEntries(
        ["a", "b"].map((panel) => [panel, step === 0 || panel === name ? ["thread/name/updated", "runtime message"] : []]),
      ),
    },
    {
      checkpoint: "response",
      value: step === 0 ? "one live claimant" : [name ? { answers: { note: { answers: [name] } } } : { code: -32601 }],
    },
  ]);
  return [
    ...routing,
    { checkpoint: "approvals without a claimant", value: [] },
    { checkpoint: "replayed approvals", value: [{ decision: "decline" }, { decision: "decline" }, { permissions: {}, scope: "turn" }] },
  ];
}

export const definition = {
  id: "connection.request-routing",
  law,
  histories: [
    ...[true, false].flatMap((reverse) => [true, false].map((lastFirst) => ({ reverse, lastFirst }))),
    "process exits and one panel reconnects",
    "request ID reused after reconnect",
  ] as History[],
  model: expectedHistory,
  check: (_, trace, expected) => {
    const outcomes = trace.map((entry, index) => {
      if (expected[index]?.value !== "one live claimant") return entry;
      // Compare the actual wire replies against each admissible singleton. A duplicate, a passive
      // handler or an expired lease cannot satisfy either alternative.
      for (const name of ["a", "b"]) {
        const candidate = [{ answers: { note: { answers: [name] } } }];
        if (!differs("claimant", "routing", entry.value, candidate)) return { ...entry, value: "one live claimant" };
      }
      return entry;
    });
    return differs("response", "routing", outcomes, expected) ?? pass;
  },
  calibrations: [
    {
      name: "both claimants answer",
      law: "routing",
      history: { enumerated: 0 },
      corrupt: (t) =>
        t.map((item, index) =>
          index === 1 ? { ...item, value: [{ answers: { note: { answers: ["b"] } } }, { answers: { note: { answers: ["a"] } } }] } : item,
        ),
    },
  ],
} satisfies OracleDefinition<History, ReturnType<typeof expectedHistory>>;
