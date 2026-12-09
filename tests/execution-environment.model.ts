// The same thread ID can refer to two different conversations. Keep the settings page and
// a chat panel open together so that a switch has to retire both pending decisions.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "runtime.pending-user-actions",
  law: {
    statement:
      "An open decision belongs to the environment and panel that presented it. Replacing the execution environment retires old navigation and confirmations and permits new actions there. Closing just the panel retires its dialog and preserves the settings page's confirmation. In the same environment, keeping or dismissing an edited fork leaves its text editable; only an explicit discard returns to its source.",
    authority:
      "Execution runtime and panel lifetimes in docs/design.md and the maintainer-approved settings and fork confirmation contracts.",
    limits:
      "A chat panel and the archive settings start open. A settings change can preserve or replace the environment, or the panel can close independently. Both environments contain an archived thread with the same ID.",
  },
  histories: ["switch environment", "close panel", "unchanged environment", "keep editing", "dismiss the dialog"],
  model: (history: string) => [
    { checkpoint: "fork and archive both await confirmation", value: { forkDialogOpen: true, archiveConfirming: true } },
    {
      checkpoint: "pending actions after the transition",
      value: {
        forkDialogOpen: history !== "close panel" && history !== "switch environment",
        archiveConfirming: history !== "switch environment",
        returnedToSource: false,
      },
    },
    ...(history === "keep editing" || history === "dismiss the dialog"
      ? [
          {
            checkpoint: "decline discard",
            value: { dialogOpen: false, draft: "unsent note", editable: true, returns: [] },
          },
          { checkpoint: "edit and explicitly discard later", value: { offeredAgain: true, returns: ["source"] } },
        ]
      : [{ checkpoint: "act on original fork confirmation", value: history === "unchanged environment" }]),
    ...(history === "switch environment"
      ? [
          { checkpoint: "confirm a new draft in the replacement", value: "replacement-source" },
          {
            checkpoint: "navigation from both environments",
            value: { retiredNavigationSent: false, currentPanelThread: "fresh" },
          },
        ]
      : []),
  ],
  check: (_, trace, expected) => differs("transition", "lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "dismissing the confirmation silently loses the draft",
      law: "lifetime",
      history: { enumerated: 4 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "decline discard" ? { ...entry, value: { ...(entry.value as object), draft: "" } } : entry,
        ),
    },
    {
      name: "a retired dialog remains actionable",
      law: "lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "pending actions after the transition"
            ? { ...entry, value: { ...(entry.value as object), forkDialogOpen: true } }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<string>;
