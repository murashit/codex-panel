// An acknowledgement can precede a disconnect or another edit. The caller must still find the intended
// value on the live connection when it resumes.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes. An unconfirmed change is retried before sending. A rejected change reports the reason and is discarded.",
  authority: "Thread settings confirmation and retry contract",
  limits:
    "One thread, one model change, and a notification burst with optional connection loss and restoration before or after acknowledgement.",
};

export type ConfirmationHistory =
  | { outcome: "unknown" | "rejected" }
  | {
      ackFirst: boolean;
      afterMatch: "superseded" | "unchanged" | "reconnect";
    };

export function expectedConfirmation(history: ConfirmationHistory) {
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
  ] as ConfirmationHistory[],
  model: expectedConfirmation,
  check: (_, trace, expected) => differs("settled", "confirmation", trace, [{ checkpoint: "settled", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "transient match clears intent after ACK",
      law: "confirmation",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: { accepted: true, active: "other", pending: { kind: "unchanged" } } }],
    },
  ],
} satisfies OracleDefinition<ConfirmationHistory>;
