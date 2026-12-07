import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(current: boolean) {
  return [
    { checkpoint: "completed", value: current ? ["untrusted"] : "rejected" },
    ...(current ? [] : [{ checkpoint: "converted after retirement", value: false }]),
  ];
}

export const definition = {
  id: "web.import-ownership",
  law: {
    statement:
      "Only an import belonging to the current view can supply prepared input. Cancellation before response suppresses conversion.",
    authority: "Composer web import contract",
    limits: "Timely response or view invalidation before settlement.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "web.import-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired view receives web context",
      law: "web.import-ownership",
      history: { enumerated: 1 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "completed" ? { ...entry, value: ["untrusted"] } : entry)),
    },
  ],
} satisfies OracleDefinition<boolean>;
