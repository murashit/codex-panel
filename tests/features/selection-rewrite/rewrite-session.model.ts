// Each attempt owns its preview and completion. Let an earlier attempt report progress after a retry to
// check that only the current result is presented.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Only the current generation supplies preview and final text. Failures expose their reason and malformed output. Each retry clears the previous result.",
  authority: "README selection rewrite and retry workflow",
  limits: "Two settled attempts and a third cancelled by closing Rewrite, including duplicate submits and late progress.",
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
export function expectedRewrite(results: Result[]) {
  return [
    { checkpoint: "open Rewrite", value: true },
    { checkpoint: "warning", value: "Please select the text again" },
    ...results.flatMap((result, index) => [
      { checkpoint: "active attempts", value: index + 1 },
      { checkpoint: "previous failure cleared", value: true },
      {
        checkpoint: "submitted request",
        value: { destination: "thread", requestsReplacement: true, instructionIncluded: true, model: "chosen-model", effort: "high" },
      },
      { checkpoint: "generating", value: true },
      { checkpoint: "reasoning", value: true },
      { checkpoint: "writing", value: true },
      { checkpoint: "progress", value: ["generating", String(index), null] },
      {
        checkpoint: "settlement",
        value: [
          result === "success" || result === "delete selection" ? "preview" : "failed",
          "",
          result === "success" ? `replacement ${index}` : result === "delete selection" ? "" : null,
        ],
      },
      ...(result === "success" || result === "delete selection"
        ? [{ checkpoint: "progress status cleared", value: true }]
        : result === "process exit" || result === "timeout"
          ? [{ checkpoint: "failure identifies cause", value: true }]
          : [
              {
                checkpoint: "failure details",
                value:
                  result === "malformed" || result === "wrong type" || result === "no answer"
                    ? {
                        message: "Codex did not return a valid selection rewrite response.",
                        rawOutput: result === "no answer" ? null : result === "malformed" ? "raw response" : '{"replacementText":42}',
                      }
                    : { message: result === "interrupted" ? "Codex turn interrupted." : "retry", rawOutput: null },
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
    ...outcomes.flatMap((first) => outcomes.map((second) => [first, second])),
    ["wrong type", "delete selection"],
    ["no answer", "success"],
    ["interrupted", "success"],
    ["process exit", "success"],
    ["timeout", "success"],
  ] satisfies Result[][],
  model: expectedRewrite,
  check: (_, trace, expected) => differs("rewrite", "generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired generation overwrites preview",
      law: "generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "progress" ? { ...v, value: ["generating", "stale", null] } : v)),
    },
  ],
} satisfies OracleDefinition<Result[]>;
