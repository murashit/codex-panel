// An intent belongs to one visit to a thread. Leaving and coming back with the same ID cannot transfer an
// outstanding reply to the new visit.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "A reply for a retired incarnation cannot settle a newer settings intent, even after returning to the same thread.",
  authority: "docs/design.md — runtime context ownership",
  limits: "Late success and rejection after returning to the same ID.",
};

export function expectedHistory() {
  return [false, "thread", null, { kind: "set", value: "gpt-5.5" }, []];
}

export const definition = {
  id: "runtime.intent-ownership",
  law,
  histories: ["accepted", "failed"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("late response", "intent", trace, [{ checkpoint: "late response", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "older reply clears the new intent",
      law: "intent",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "late response", value: [false, "thread", null, { kind: "unchanged" }, []] }],
    },
  ],
} satisfies OracleDefinition;
