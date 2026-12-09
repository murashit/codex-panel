// A conflict means the reader's acknowledgement was not accepted. Refresh for display,
// but do not mark the newly reported revision read on behalf of a user who hasn't acted again.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

type History = { refreshed: "seen" | "updated"; reactivate: boolean };

export const definition = {
  id: "receipts.conflict-retry",
  law: {
    statement:
      "A rejected read acknowledgement refreshes the unread revision without marking it read. A fresh activation may acknowledge that revision, whether it changed or not.",
    authority: "Codex thread/readState/update expectedRevision contract: conflicts require a fresh user action",
    limits: "One open thread, one conflict and a refresh returning the same or a newer unread revision.",
  },
  histories: (["seen", "updated"] as const).flatMap((refreshed) => [false, true].map((reactivate) => ({ refreshed, reactivate }))),
  model: ({ refreshed, reactivate }) => [
    { checkpoint: "after conflict", value: { receipt: { revision: refreshed, unread: true }, marked: ["seen"] } },
    {
      checkpoint: "settled",
      value: {
        receipt: { revision: refreshed, unread: !reactivate },
        marked: reactivate ? ["seen", refreshed] : ["seen"],
      },
    },
  ],
  check: (_, trace, expected) => differs("receipt", "receipts.conflict-retry", trace, expected) ?? pass,
  calibrations: [
    {
      name: "automatically acknowledges the refreshed revision",
      law: "receipts.conflict-retry",
      history: { enumerated: 2 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "after conflict"
            ? { ...entry, value: { receipt: { revision: "updated", unread: false }, marked: ["seen", "updated"] } }
            : entry,
        ),
    },
    {
      name: "retries using the original stale revision",
      law: "receipts.conflict-retry",
      history: { enumerated: 3 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "settled"
            ? { ...entry, value: { receipt: { revision: "updated", unread: false }, marked: ["seen", "seen"] } }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
