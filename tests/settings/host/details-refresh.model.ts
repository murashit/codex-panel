import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Section = "models" | "hooks" | "archive";
const sections: readonly Section[] = ["models", "hooks", "archive"];
const histories: Section[][] = [["hooks"], ["archive"], ["models"], ["hooks", "archive"]];

export const definition = {
  id: "settings.details-refresh",
  law: {
    statement:
      "After a settings refresh, each section shows its last successful result and identifies its own failure, if any. Retrying updates failed sections and clears their errors.",
    authority:
      "During [settings refresh](https://github.com/murashit/codex-panel/commit/d72ceacd9433eed0bdd325edf3c87c1619e229f2), a failed hooks read leaves new model choices usable. The test expects retrying hooks to clear that section’s error.",
    limits:
      "Previously loaded model choices, hooks and archived threads. A section's next read can fail while another succeeds; a subsequent retry succeeds.",
  },
  histories,
  model: (failed: Section[]) => {
    const view = (available: (key: Section) => "first" | "next", errors: Section[]) =>
      Object.fromEntries(
        sections.map((key) => [key, { first: available(key) === "first", next: available(key) === "next", error: errors.includes(key) }]),
      );
    return [
      { checkpoint: "opened", value: view(() => "first", []) },
      { checkpoint: "partial refresh", value: view((key) => (failed.includes(key) ? "first" : "next"), failed) },
      { checkpoint: "retry", value: view(() => "next", []) },
    ];
  },
  check: (_, trace, expected) => differs("settings details", "refresh", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale hooks are hidden on read failure",
      law: "refresh",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint !== "partial refresh"
            ? entry
            : {
                ...entry,
                value: { ...(entry.value as object), hooks: { first: false, next: false, error: true } },
              },
        ),
    },
  ],
} satisfies OracleDefinition<Section[]>;
