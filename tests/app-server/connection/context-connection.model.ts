// An incoming request has one reply channel. Follow panel claims in dispatch order and observe which panel
// replies or whether the caller receives a rejection.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Live panels receive logs and notifications left unhandled by the context. The first claiming live panel answers an inbound request. A reply from a closed connection cannot settle a request in the replacement process, even when its ID is reused. With no claimant, command, file-change and permission approvals stay pending for Codex to replay. Other valid unclaimed requests receive a method-not-found error. Malformed approval and MCP elicitation parameters receive an invalid-params reply without reaching a panel.",
  authority: "App-server connection lease contract",
  limits:
    "Two claimants in both connection and disconnect orders, followed by replay to a new claimant. One reconnect reuses a request ID.",
};

type History =
  | { reverse: boolean; lastFirst: boolean }
  | "invalid requests then valid requests"
  | "process exits and one panel reconnects"
  | "request ID reused after reconnect";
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
  if (typeof history === "string")
    return [
      { checkpoint: "invalid envelopes", value: { noPanelAction: true, diagnostics: true, noReply: true } },
      { checkpoint: "invalid request", value: { passedToPanel: false, invalidParams: true } },
      { checkpoint: "valid requests still arrive", value: true },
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
      value: [name ? { answers: { note: { answers: [name] } } } : { code: -32601, unclaimed: true }],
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
    "invalid requests then valid requests",
    "process exits and one panel reconnects",
    "request ID reused after reconnect",
  ] as History[],
  model: expectedHistory,
  check: (_, trace, expected) => differs("response", "routing", trace, expected) ?? pass,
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
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
