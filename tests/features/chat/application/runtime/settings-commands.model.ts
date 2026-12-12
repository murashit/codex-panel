import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export const definition = {
  id: "runtime.intent-ownership",
  law: {
    statement:
      "After leaving and revisiting the same thread, a late response cannot settle or report an error on the new selection. Selecting even the same model again can complete with the new response.",
    authority:
      "Reopen a conversation and choose the same model again. A late response to the first choice cannot confirm the second. The test distinguishes local requests. Server [settings notifications](../src/generated/app-server/v2/ThreadSettingsUpdatedNotification.ts) carry no visit ID.",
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
