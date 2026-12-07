import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export interface ConfirmationHistory {
  ackFirst: boolean;
  afterMatch: "superseded" | "unchanged" | "reconnect";
}

export function expectedConfirmation({ afterMatch }: ConfirmationHistory) {
  const accepted = afterMatch === "unchanged";
  return {
    accepted,
    active: afterMatch === "superseded" ? "other" : "requested",
    pending: accepted ? { kind: "unchanged" } : { kind: "set", value: "requested" },
  };
}

export const definition = {
  id: "runtime.settings-confirmation",
  law: {
    statement:
      "An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes.",
    authority: "Thread settings confirmation and retry contract",
    limits:
      "One thread, one model change, and a notification burst with optional connection loss and restoration before or after acknowledgement.",
  },
  histories: [true, false].flatMap((ackFirst) =>
    (["superseded", "unchanged", "reconnect"] as const).map((afterMatch) => ({ ackFirst, afterMatch })),
  ),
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
