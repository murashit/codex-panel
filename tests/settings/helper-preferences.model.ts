import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

type Helper = "Automatic thread naming" | "Selection rewrite";
export const definition = {
  id: "settings.helper-preferences",
  law: {
    statement:
      "Refreshing the model catalog keeps a helper’s saved model and effort selected and keyboard focus in place. Models no longer offered disappear as alternatives. Choosing Codex default for effort clears only that preference, including after reopening.",
    authority: "Helper model selection and catalog refresh, f3207fc8b; the saved model and effort are independent vault preferences.",
    limits:
      "The catalog becomes empty while one helper model has keyboard focus. The saved model is not required to remain available from the provider.",
  },
  histories: ["Automatic thread naming", "Selection rewrite"] as const,
  model: (_helper: Helper) => [
    { checkpoint: "catalog available", value: [true, true, true] },
    { checkpoint: "catalog replaced", value: [true, true, true, true] },
    { checkpoint: "reopened defaults", value: [true, true, true] },
  ],
  check: (_, trace, expected) => differs("helper preferences", "catalog refresh", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a fresh catalog silently replaces the saved model with its default",
      law: "catalog refresh",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "catalog replaced" ? { ...entry, value: [false, true, true, true] } : entry)),
    },
  ],
} satisfies OracleDefinition<Helper>;
