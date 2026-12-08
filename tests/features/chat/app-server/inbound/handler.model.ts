// The child request retains its original reply channel and parent turn. Starting more work must not
// redirect either the answer or the displayed result.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Respond once to the original child request and attach the visible result to its original parent turn, including when newer work starts. A request resolved by the server disappears without a local answer.",
  authority: "Conversation turn and subagent request ownership",
  limits: "An old answer delivered during the next running turn or a subsequent optimistic start.",
};

export function expectedHistory(phase: string) {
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
  histories: ["running", "starting", "resolved by server"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("answer", "parent", trace, expected) ?? pass,
  calibrations: [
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
