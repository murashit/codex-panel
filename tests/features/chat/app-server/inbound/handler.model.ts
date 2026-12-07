import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory() {
  return [
    { checkpoint: "waiting", value: ["turn-active-prompt", "turn-active-answer", "approvalResult"] },
    {
      checkpoint: "settled",
      value: [[[81, { decision: "accept" }]], 0, "turn-active", "allowed", "command", "next-turn", "next-turn-prompt", true, false],
    },
  ];
}

export const definition = {
  id: "inbound.child-answer",
  law: {
    statement:
      "Respond once to the original child request and attach the visible result to its original parent turn, including when newer work starts.",
    authority: "Conversation turn and subagent request ownership",
    limits: "An old answer delivered during the next running turn or a subsequent optimistic start.",
  },
  histories: ["running", "starting"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("answer", "parent", trace, expected) ?? pass,
  calibrations: [
    {
      name: "answer moves into newer turn",
      law: "parent",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "settled" && Array.isArray(entry.value)
            ? { ...entry, value: entry.value.map((field, i) => (i === 2 ? "next-turn" : field)) }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition;
