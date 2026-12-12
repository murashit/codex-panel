import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Respond once to the original child request and attach the visible result to its original parent turn, including when newer work starts. A request resolved by the server disappears without a local answer; a different request pending in the same panel remains answerable on its original channel. A failed delivery is reported rather than shown as answered; a retry, or a replay after closure, can still settle the child request once.",
  authority:
    "A [server resolution](../src/generated/app-server/v2/ServerRequestResolvedNotification.ts) names one request. Resolving a child request removes its control and leaves a different pending request actionable.",
  limits:
    "An old answer during the next running turn or a subsequent optimistic start, and concurrent parent and child approvals that resolve in either order, fail delivery, or replay after closure.",
};

export function expectedHistory(phase: string) {
  if (phase === "approval delivery fails" || phase === "approval scope closes")
    return [
      {
        checkpoint: "answer not delivered",
        value: {
          delivered: [],
          rejected: 0,
          markedAnswered: false,
          ...(phase === "approval delivery fails" ? { failureReported: true } : {}),
        },
      },
      {
        checkpoint: "child answer after retry",
        value: { delivered: [[81, { decision: "accept" }]], pending: 0, visibleTurns: ["turn-active"] },
      },
    ];
  if (phase === "resolve child while parent waits" || phase === "resolve parent while child waits") {
    const remaining = phase === "resolve child while parent waits" ? 82 : 81;
    return [
      { checkpoint: "other request still actionable", value: { waiting: [remaining], replies: [] } },
      { checkpoint: "answer the remaining request", value: { waiting: [], replies: [[remaining, { decision: "accept" }]] } },
    ];
  }
  if (phase === "resolved by server")
    return [{ checkpoint: "server resolved the request", value: { pending: 0, replies: 0, visibleResults: 0 } }];
  return [
    { checkpoint: "visible result turns", value: ["turn-active"] },
    { checkpoint: "waiting", value: ["turn-active-prompt", "turn-active-answer", "approvalResult"] },
    {
      checkpoint: "settled",
      value: [[[81, { decision: "accept" }]], 0, [["turn-active", "allowed", "command"]], "next-turn", "next-turn-prompt", 1, 0],
    },
  ];
}

export const definition = {
  id: "inbound.child-answer",
  law,
  histories: [
    "running",
    "starting",
    "resolved by server",
    "resolve child while parent waits",
    "resolve parent while child waits",
    "approval delivery fails",
    "approval scope closes",
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("answer", "parent", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a failed response is shown as answered",
      law: "parent",
      history: { enumerated: 5 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "answer not delivered" ? { ...entry, value: { ...(entry.value as object), markedAnswered: true } } : entry,
        ),
    },
    {
      name: "resolving the child also retires the parent approval",
      law: "parent",
      history: { enumerated: 3 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "other request still actionable" ? { ...entry, value: { waiting: [], replies: [] } } : entry,
        ),
    },
    {
      name: "a second answer is visible under the newer turn",
      law: "parent",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "visible result turns" ? { ...entry, value: ["turn-active", "next-turn"] } : entry)),
    },
    {
      name: "answer moves into newer turn",
      law: "parent",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "settled" && Array.isArray(entry.value)
            ? { ...entry, value: entry.value.map((field, i) => (i === 2 ? [["next-turn", "allowed", "command"]] : field)) }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<string>;
