import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(action: string) {
  return [{ checkpoint: "closed", value: [action === "discard", 0] }];
}

export const definition = {
  id: "fork.discard-consent",
  law: {
    statement: "Only the explicit discard action authorizes loss of the draft. Closing always releases the dialog contents.",
    authority: "Draft preservation when returning to the source thread",
    limits: "Dismissal and both dialog buttons.",
  },
  histories: ["close", "keep", "discard"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "fork.discard-consent", trace, expected) ?? pass,
  calibrations: [
    {
      name: "dismissal discarded draft",
      law: "fork.discard-consent",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "closed", value: [true, 0] }],
    },
  ],
} satisfies OracleDefinition<string>;
