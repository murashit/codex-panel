// Each attempt owns its preview and completion. Let an earlier attempt report progress after a retry to
// check that only the current result is presented.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Rewrite sends the whole selected passage, with nearby context and a visible indication when context is omitted. It asks Codex to preserve Obsidian markup unless the user requests a change. An unsupported server request gets a protocol error without interrupting the rewrite. Only the current generation supplies preview and final text; failures leave no applicable proposal, explain their cause, and allow retry.",
  authority: "README selection rewrite and retry workflow",
  limits:
    "Checks the instructions sent, not whether a model follows them. Two settled attempts and a third cancelled by closing Rewrite, including duplicate submits and late progress. Covers short and oversized selections in long notes without requiring a particular excerpt length or exact diagnostic wording.",
};

export type Result =
  | "success"
  | "failure"
  | "malformed"
  | "wrong type"
  | "delete selection"
  | "no answer"
  | "interrupted"
  | "process exit"
  | "timeout";
interface RewriteHistory {
  results: Result[];
  passage: "short note" | "long note" | "long selection";
}
export function expectedRewrite({ results }: RewriteHistory) {
  return [
    { checkpoint: "open Rewrite", value: true },
    { checkpoint: "warning", value: "Please select the text again" },
    ...results.flatMap((result, index) => [
      { checkpoint: "active attempts", value: index + 1 },
      { checkpoint: "previous failure cleared", value: true },
      {
        checkpoint: "submitted request",
        value: {
          destination: "thread",
          requestsReplacement: true,
          preserveMarkupUnlessAsked: true,
          instructionIncluded: true,
          completeSelection: true,
          relevantContext: true,
          model: "chosen-model",
          effort: "high",
        },
      },
      ...(index === 0 ? [{ checkpoint: "unexpected request rejected", value: true }] : []),
      { checkpoint: "generating", value: true },
      { checkpoint: "reasoning", value: true },
      { checkpoint: "writing", value: true },
      { checkpoint: "progress", value: [String(index), null] },
      {
        checkpoint: "settlement",
        value: ["", result === "success" ? `replacement ${index}` : result === "delete selection" ? "" : null],
      },
      ...(result === "success" || result === "delete selection"
        ? [{ checkpoint: "progress status cleared", value: true }]
        : [
            {
              checkpoint: "failure details",
              value: {
                causeExplained: true,
                rawOutput: result === "wrong type" ? '{"replacementText":42}' : result === "malformed" ? "raw response" : null,
              },
            },
          ]),
    ]),
    { checkpoint: "closing cancels generation", value: true },
  ];
}

const outcomes: Result[] = ["success", "failure", "malformed"];

export const definition = {
  id: "rewrite.generation",
  law,
  histories: [
    ...(
      [
        ...outcomes.flatMap((first) => outcomes.map((second) => [first, second])),
        ["wrong type", "delete selection"],
        ["no answer", "success"],
        ["interrupted", "success"],
        ["process exit", "success"],
        ["timeout", "success"],
      ] satisfies Result[][]
    ).map((results) => ({ results, passage: "short note" as const })),
    { results: ["success", "failure"], passage: "long note" },
    { results: ["failure", "success"], passage: "long selection" },
  ] satisfies RewriteHistory[],
  model: expectedRewrite,
  check: (_, trace, expected) => differs("rewrite", "generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired generation overwrites preview",
      law: "generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "progress" ? { ...v, value: ["stale", null] } : v)),
    },
  ],
} satisfies OracleDefinition<RewriteHistory>;
