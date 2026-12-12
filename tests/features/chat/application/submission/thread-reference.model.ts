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
  "two complete turns exceed the budget by one byte",
  "correct a reference to the current conversation",
] as const;
type History = (typeof histories)[number];
export const definition = {
  id: "conversation.reference",
  law: {
    statement:
      "Referencing another conversation attaches that conversation's recent exchange to the question sent in the current one. A failed lookup sends no question. The current conversation cannot reference itself. A different conversation with the same title can be referenced. If the target is invalid or ambiguous, Panel explains why without adding an unrelated error. The question stays editable and correcting it sends it once in the original conversation.",
    authority:
      "[Work with Codex in Obsidian](../README.md#work-with-codex-in-obsidian). An ambiguous /refer target needs a correction before sending. A unique different thread with the same title as the current one is valid.",
    limits:
      "The current conversation and up to two reference candidates. Reads the recent page, including a partial page. A failed read, an empty conversation, or a lost connection leaves the current question unsent.",
  },
  histories,
  model: (history: History) => {
    if (
      history === "correct a missing reference" ||
      history === "correct an ambiguous reference" ||
      history === "correct a reference to the current conversation"
    ) {
      const query =
        history === "correct a missing reference" ? "LostTitle" : history === "correct an ambiguous reference" ? "Res" : "Current";
      return [
        {
          checkpoint: "unresolved reference",
          value: {
            draft: `/refer ${query} Use that decision`,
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
    const oneByteOver = history === "two complete turns exceed the budget by one byte";
    const readable = exactFit || oneByteOver || oversized || history === "complete reference" || history === "earlier turns available";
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
                exchange: oneByteOver
                  ? ["Final decision"]
                  : exactFit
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
                reportedTurns: oversized || oneByteOver ? 1 : 2,
                labeledTurnsInOrder: true,
                omittedForSize: history === "earlier turns available" || oneByteOver ? 1 : 0,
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
    {
      name: "referencing the current conversation sends the question back to itself",
      history: { enumerated: histories.indexOf("correct a reference to the current conversation") },
      law: "conversation",
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "unresolved reference" ? { ...entry, value: { draft: "", explained: false, reads: 1, sends: 1 } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
