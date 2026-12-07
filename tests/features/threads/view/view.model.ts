import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

export function expectedHistory() {
  return [{ checkpoint: "notices", value: [2, 0, ["Could not open panel"]] }];
}

export const definition = {
  id: "threads.view-notification",
  law: {
    statement: "A navigation failure can notify the owning open view only. Closing it suppresses a later failure.",
    authority: "Execution context and view ownership",
    limits: "Thread or new panel navigation with two failures and a close between.",
  },
  histories: ["thread", "new-panel"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "threads.view-notification", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late view error displayed",
      law: "threads.view-notification",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "notices", value: [2, 0, ["Could not open panel", "Closed view navigation failed"]] }],
    },
  ],
} satisfies OracleDefinition;
