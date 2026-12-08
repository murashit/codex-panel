import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "composer.live-skills",
  law: {
    statement:
      "A skill added while the composer is open becomes selectable from the current suggestion list without retyping or reconnecting.",
    authority: "Maintainer-approved skill picker workflow and Codex skills/changed notification",
    limits: "One addition while a matching skill prefix is typed, with zero or one previous match.",
  },
  histories: ["already matching", "first match"] as const,
  model: (history: string) => {
    const earlier = history === "already matching" ? ["$oracle-first"] : [];
    return [
      { checkpoint: "before installation", value: earlier },
      { checkpoint: "after notification", value: [...earlier, "$oracle-next"] },
      { checkpoint: "selected in composer", value: "Use $oracle-next" },
    ];
  },
  check: (_, trace, expected) => differs("picker", "live skills", trace, expected) ?? pass,
  calibrations: [
    {
      name: "open picker stays on the old skill list",
      history: { enumerated: 0 },
      law: "live skills",
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "after notification" ? { ...entry, value: ["$oracle-first"] } : entry)),
    },
  ],
} satisfies OracleDefinition<string>;
