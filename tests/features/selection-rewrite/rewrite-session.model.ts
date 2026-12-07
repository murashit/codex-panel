import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export type Result = "success" | "failure";
export function expectedRewrite(results: Result[]) {
  return results.flatMap((result, index) => [
    { checkpoint: "progress", value: ["generating", String(index), null] },
    {
      checkpoint: "settlement",
      value: [result === "success" ? "preview" : "failed", "", result === "success" ? `replacement ${index}` : null],
    },
  ]);
}

const outcomes: Result[] = ["success", "failure"];

export const definition = {
  id: "rewrite.generation",
  law: {
    statement: "Only the current generation supplies preview and final text. Each retry starts a fresh attempt after success or failure.",
    authority: "README selection rewrite and retry workflow",
    limits: "Two attempts, including late progress from each settled attempt.",
  },
  histories: outcomes.flatMap((first) => outcomes.map((second) => [first, second])),
  model: expectedRewrite,
  check: (_, trace, expected) => differs("rewrite", "generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired generation overwrites preview",
      law: "generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v, i) => (i === 2 ? { ...v, value: ["generating", "stale", null] } : v)),
    },
  ],
} satisfies OracleDefinition<Result[]>;
