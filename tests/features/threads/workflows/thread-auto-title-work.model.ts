import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

export function expectedHistory({ id }: { id: string; event: string }) {
  return id === "thread" ? [] : [["thread", "Generated title"]];
}

export const definition = {
  id: "title.generation-ownership",
  law: {
    statement: "A manual rename or archival supersedes generated title work for that thread; unrelated threads keep their work.",
    authority: "docs/design.md — Which state wins",
    limits: "Two threads and one in-flight generation.",
  },
  histories: ["thread", "other"].flatMap((id) => ["rename", "archive"].map((event) => ({ id, event }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("writes", "ownership", trace, [{ checkpoint: "writes", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "generated title overwrites a manual rename",
      law: "ownership",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "writes", value: [["thread", "Generated title"]] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
