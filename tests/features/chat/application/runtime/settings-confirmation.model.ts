import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes. An unconfirmed change is retried before sending. A rejected change reports the reason and is discarded. A model change that also normalizes effort is not confirmed by a snapshot matching just one field.",
  authority:
    "The [thread settings](../src/generated/app-server/v2/ThreadSettings.ts) report both model and effort. If the model change also adjusts effort, matching the model alone leaves the change unconfirmed.",
  limits:
    "One thread, a model change with or without effort normalization, and a notification burst with optional connection loss and restoration before or after acknowledgement.",
};

export type ConfirmationHistory =
  | { firstField: "model" | "effort" }
  | { outcome: "unknown" | "rejected" }
  | {
      ackFirst: boolean;
      afterMatch: "superseded" | "unchanged" | "reconnect";
    };

export function expectedConfirmation(history: ConfirmationHistory) {
  if ("firstField" in history)
    return { prematurelyAccepted: false, submitted: [{ model: "narrow", effort: "medium" }], accepted: true, active: ["narrow", "medium"] };
  if ("outcome" in history)
    return {
      keptSelection: history.outcome === "unknown",
      explained: true,
      appliedBeforeSending: true,
      modelUpdates: history.outcome === "unknown" ? ["requested", "requested"] : ["requested"],
    };
  const { afterMatch } = history;
  const accepted = afterMatch === "unchanged";
  return {
    accepted,
    active: afterMatch === "superseded" ? "other" : "requested",
    pending: accepted ? { kind: "unchanged" } : { kind: "set", value: "requested" },
  };
}

export const definition = {
  id: "runtime.settings-confirmation",
  law,
  histories: [
    ...[true, false].flatMap((ackFirst) =>
      (["superseded", "unchanged", "reconnect"] as const).map((afterMatch) => ({ ackFirst, afterMatch })),
    ),
    { outcome: "unknown" },
    { outcome: "rejected" },
    { firstField: "model" },
    { firstField: "effort" },
  ] as ConfirmationHistory[],
  model: expectedConfirmation,
  check: (_, trace, expected) => differs("settled", "confirmation", trace, [{ checkpoint: "settled", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "only the model matches, but the entire change was accepted",
      law: "confirmation",
      history: { enumerated: 8 },
      corrupt: (trace) => trace.map((entry) => ({ ...entry, value: { ...(entry.value as object), prematurelyAccepted: true } })),
    },
    {
      name: "transient match clears intent after ACK",
      law: "confirmation",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: { accepted: true, active: "other", pending: { kind: "unchanged" } } }],
    },
  ],
} satisfies OracleDefinition<ConfirmationHistory>;
