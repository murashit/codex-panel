import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

type Choice =
  | { kind: "question"; choice: "Submit" | "Skip" | "Cancel" }
  | { kind: "command"; choice: "Allow" | "Allow session" | "Deny" | "Cancel" }
  | { kind: "MCP"; choice: "Accept" | "Decline" | "Cancel" };
type History = Choice & { laterFirst: boolean };
function result(history: Choice, answer: string): unknown {
  if (history.kind === "question") {
    if (history.choice === "Cancel") return { cancelled: true };
    return { answers: history.choice === "Skip" ? {} : { note: { answers: [answer] } } };
  }
  if (history.kind === "command")
    return { decision: { Allow: "accept", "Allow session": "acceptForSession", Deny: "decline", Cancel: "cancel" }[history.choice] };
  return { action: history.choice.toLowerCase(), content: history.choice === "Accept" ? { note: answer } : null, _meta: null };
}
export const definition = {
  id: "inbound.concurrent-answers",
  law: {
    statement:
      "Answering, skipping or cancelling a displayed request settles only that request once. Another open request retains its own answer and remains actionable.",
    authority:
      "[Conversation events](design.md#conversation-events). Answer one of two forms with the same field name. Its neighbor must retain its own draft and responder.",
    limits: "Two requests of the same kind in one conversation. Both forms use the same field name. Each offered decision is exercised.",
  },
  histories: [
    ...(["Submit", "Skip", "Cancel"] as const).map((choice) => ({ kind: "question" as const, choice })),
    ...(["Allow", "Allow session", "Deny", "Cancel"] as const).map((choice) => ({ kind: "command" as const, choice })),
    ...(["Accept", "Decline", "Cancel"] as const).map((choice) => ({ kind: "MCP" as const, choice })),
  ].flatMap((choice) => [false, true].map((laterFirst) => ({ ...choice, laterFirst }))),
  model: (history: History) => {
    const first = result(history, "first answer");
    const second = result(
      history.kind === "MCP"
        ? { kind: "MCP", choice: "Accept" }
        : history.kind === "command"
          ? { kind: "command", choice: "Allow" }
          : { kind: "question", choice: "Submit" },
      "second answer",
    );
    return [
      { checkpoint: "first decision", value: { first: [first], second: [], remaining: ["Request B"] } },
      { checkpoint: "second decision", value: { first: [first], second: [second], remaining: [] } },
    ];
  },
  check: (_, trace, expected) => differs("reply", "request owner", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a first decision also settles the second request",
      law: "request owner",
      history: { enumerated: 0 },
      corrupt: (t) =>
        t.map((entry, i) =>
          i === 0
            ? {
                ...entry,
                value: {
                  first: [{ answers: { note: { answers: ["first answer"] } } }],
                  second: [{ answers: { note: { answers: ["first answer"] } } }],
                  remaining: [],
                },
              }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
