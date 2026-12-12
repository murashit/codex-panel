import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Sending preserves subsequent typing. An unconfirmed follow-up stays out of the next send and appears once when echoed. If the current send is refused, its text returns ahead of the new draft. A command can supply replacement text or carry the draft into its intended conversation.",
  authority:
    "Type B while sending A. [Preserving edits during submission](https://github.com/murashit/codex-panel/commit/fa211370f24fac7c54309b0c95ca259263216564) means acceptance leaves B alone. On refusal the test puts A ahead of B to retain typing order.",
  limits:
    "Two overlapping claims, accepted or refused sends, /goal edit, /rollback, and /resume opening the intended or a different conversation.",
};

type History =
  | "accepted"
  | "failed"
  | "resume intended"
  | "open other"
  | "rollback"
  | "edit current goal"
  | "send accepted"
  | "send refused"
  | "follow-up could not be sent"
  | "follow-up delivery unknown"
  | "follow-up refused"
  | "leave before follow-up refusal"
  | "fork send refused"
  | "leave before fork refusal";
export function expectedHistory(outcome: History) {
  if (outcome === "follow-up could not be sent")
    return [
      { checkpoint: "after local refusal", value: { draft: "Correction", reasonShown: true } },
      { checkpoint: "retried follow-up", value: [{ thread: "A", turn: "running", text: "Correction" }] },
    ];
  if (outcome === "follow-up delivery unknown")
    return [
      { checkpoint: "pending follow-up visible", value: true },
      { checkpoint: "draft after uncertain delivery", value: "Next thought" },
      { checkpoint: "next send and echoed follow-up", value: { thread: "A", text: "Next thought", corrections: 1 } },
    ];
  if (outcome === "follow-up refused" || outcome === "leave before follow-up refusal") {
    const stayed = outcome === "follow-up refused";
    const draft = stayed ? "Correction\n\nNext thought" : "Question for B";
    return [
      { checkpoint: "pending follow-up visible", value: true },
      { checkpoint: "after follow-up refusal", value: { settled: true, draft, errorShown: stayed, correctionVisible: false } },
      { checkpoint: "send current draft", value: { thread: stayed ? "A" : "B", turn: stayed ? "running" : null, text: draft } },
    ];
  }
  if (outcome === "fork send refused" || outcome === "leave before fork refusal") {
    const stayed = outcome === "fork send refused";
    const destination = stayed ? "forked" : "other";
    const draft = stayed ? "original\n\nlater" : "other draft";
    return [
      { checkpoint: "after server refusal", value: { destination, draft, refusalShown: stayed, submittedRow: false, archived: 0 } },
      { checkpoint: "retry awaiting acceptance", value: { destination, text: draft, archived: 0 } },
      { checkpoint: "after retry", value: { created: 1, archived: Number(stayed) } },
    ];
  }
  if (outcome === "edit current goal" || outcome === "send accepted" || outcome === "send refused")
    return [
      {
        checkpoint: "draft after operation",
        value:
          outcome === "edit current goal"
            ? "/goal set Current objective\n\nnext question"
            : outcome === "send accepted"
              ? "next question"
              : "first message\n\nnext question",
      },
    ];
  if (outcome === "rollback") return [{ checkpoint: "replacement draft", value: "three\n\nnext question" }];
  if (outcome === "resume intended" || outcome === "open other") {
    const draft = outcome === "resume intended" ? "next question" : "";
    return [
      { checkpoint: "draft in opened conversation", value: [outcome === "resume intended" ? "B" : "C", draft] },
      ...(outcome === "open other" ? [{ checkpoint: "sent before resume finished", value: ["C"] }] : []),
      { checkpoint: "after command settles", value: draft },
    ];
  }
  return [
    { checkpoint: "claim", value: ["first message", ""] },
    { checkpoint: "next", value: "next message" },
    { checkpoint: "exclusive claim", value: { duplicateRefused: true, draft: "" } },
    { checkpoint: "settled", value: outcome === "accepted" ? "later message" : "next message\n\nlater message" },
    { checkpoint: "next send", value: outcome === "accepted" ? "later message" : "next message\n\nlater message" },
  ];
}

export const definition = {
  id: "composer.draft-claim",
  law,
  histories: [
    "accepted",
    "failed",
    "resume intended",
    "open other",
    "rollback",
    "edit current goal",
    "send accepted",
    "send refused",
    "follow-up could not be sent",
    "follow-up delivery unknown",
    "follow-up refused",
    "leave before follow-up refusal",
    "fork send refused",
    "leave before fork refusal",
  ] as const,
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "composer.draft-claim", trace, expected) ?? pass,
  calibrations: [
    {
      name: "old claim clears newer draft",
      law: "composer.draft-claim",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "settled" ? { ...entry, value: "first message" } : entry)),
    },
    {
      name: "old claim restores text while the newer claim still owns the draft",
      law: "composer.draft-claim",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "exclusive claim" ? { ...entry, value: { duplicateRefused: true, draft: "first message" } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
