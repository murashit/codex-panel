import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const histories = [
  "complete reference",
  "earlier turns available",
  "unavailable",
  "no saved turns",
  "disconnected",
  "long recent turn",
  "many follow-ups",
  "two complete turns fit",
  "one message beyond the retained window",
  "correct a missing reference",
  "correct an ambiguous reference",
] as const;
type History = (typeof histories)[number];
export const definition = {
  id: "conversation.reference",
  law: {
    statement:
      "Referencing another conversation attaches that conversation's recent exchange to the question sent in the current one. A failed lookup sends no question. If the name is missing or ambiguous, the question stays editable and correcting the name sends it once in the original conversation.",
    authority: "README /refer workflow and maintainer decision",
    limits:
      "The current conversation and up to two reference candidates. Reads the recent page, including a partial page. A failed read, an empty conversation, or a lost connection leaves the current question unsent.",
  },
  histories,
  model: (history: History) => {
    if (history === "correct a missing reference" || history === "correct an ambiguous reference") {
      const missing = history === "correct a missing reference";
      return [
        {
          checkpoint: "unresolved reference",
          value: {
            draft: `/refer ${missing ? "LostTitle" : "Res"} Use that decision`,
            explained: true,
            reads: 0,
            sends: 0,
          },
        },
        {
          checkpoint: "corrected question",
          value: { reads: ["B"], destinations: ["A"], question: true, attached: true, references: ["B"], draft: "" },
        },
      ];
    }
    const oversized =
      history === "long recent turn" || history === "many follow-ups" || history === "one message beyond the retained window";
    const exactFit = history === "two complete turns fit";
    const readable = exactFit || oversized || history === "complete reference" || history === "earlier turns available";
    return [
      { checkpoint: "read from", value: history === "disconnected" ? [] : ["B"] },
      {
        checkpoint: "sent from current conversation",
        value: !readable
          ? []
          : [
              {
                destination: "A",
                question: true,
                exchange: exactFit
                  ? ["First decision", "Final decision"]
                  : oversized
                    ? { firstQuestion: true, latestMessage: true, ordered: true, truncated: true, omissionsAgree: true }
                    : [
                        ["User", "What did we decide?"],
                        ["Codex", "Decision from B"],
                        ["Codex", "One more detail"],
                        ["User", "Why that choice?"],
                        ["Codex", "It was reversible"],
                        ["User follow-up", "Keep a backup"],
                        ["Codex plan", "Copy the notebook first"],
                      ],
                mentionsEarlier: history === "earlier turns available",
                reportedTurns: oversized ? 1 : 2,
                labeledTurnsInOrder: true,
                omittedForSize: history === "earlier turns available" ? 1 : 0,
              },
            ],
      },
      { checkpoint: "visible question cites Research", value: readable },
      { checkpoint: "lookup failure explained", value: !readable },
      { checkpoint: "submission completed", value: true },
      { checkpoint: "open conversation", value: "A" },
    ];
  },
  check: (_, trace, expected) => differs("reference", "conversation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a failed lookup sends an ungrounded question",
      history: { enumerated: 2 },
      law: "conversation",
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "sent from current conversation" ? { ...entry, value: [{ destination: "A" }] } : entry)),
    },
  ],
} satisfies OracleDefinition<History>;
