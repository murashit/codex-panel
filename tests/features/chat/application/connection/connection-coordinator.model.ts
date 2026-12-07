import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(currentFirst: boolean) {
  let current: string | null = null;
  return (currentFirst ? ["current", "obsolete"] : ["obsolete", "current"]).map((checkpoint) => {
    if (checkpoint === "current") current = "/current";
    return { checkpoint, value: [2, current] };
  });
}

export const definition = {
  id: "connection.context-generation",
  law: {
    statement: "An initialization retired by invalidation cannot publish metadata over its successor.",
    authority: "Runtime context ownership in docs/design.md",
    limits: "Both reply orders for two contexts.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "connection.context-generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired context replaces metadata",
      law: "connection.context-generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((e) => (e.checkpoint === "obsolete" ? { ...e, value: [2, "/obsolete"] } : e)),
    },
  ],
} satisfies OracleDefinition<boolean>;
