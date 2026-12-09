// Returning to the same ID and selecting the same model makes an old and new
// request indistinguishable by their values. Only the current request's reply counts.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export const definition = {
  id: "runtime.intent-ownership",
  law: {
    statement:
      "After leaving and revisiting the same thread, a late response cannot settle or report an error on the new selection. Selecting even the same model again can complete with the new response.",
    authority: "docs/design.md: a retired result cannot update its replacement, even when the thread ID matches.",
    limits: "Two visits with outstanding requests for the same model. The old request may succeed, be rejected, or lose its reply.",
  },
  histories: ["accepted", "rejected", "failed"] as const,
  model: () => [
    { checkpoint: "old reply and current notification", value: { oldAccepted: false, newSettled: false, notices: [] } },
    {
      checkpoint: "current reply",
      value: {
        newAccepted: true,
        writes: [
          ["thread", "gpt-5.5"],
          ["thread", "gpt-5.5"],
        ],
        notices: [],
      },
    },
  ],
  check: (_, trace, expected) => differs("settings request", "intent", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the old acknowledgement settles the new selection",
      history: { enumerated: 0 },
      law: "intent",
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "current reply" ? entry : { ...entry, value: { oldAccepted: false, newSettled: true, notices: [] } },
        ),
    },
  ],
} satisfies OracleDefinition;
