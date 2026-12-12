import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export type SkillChange = "already matching" | "first match" | "disable a match" | "remove last match" | "replace a match";

export const definition = {
  id: "composer.live-skills",
  law: {
    statement:
      "Without retyping or reconnecting, an open skill picker offers the matching skills in the refreshed Codex catalog. A removed or disabled skill is no longer offered; a remaining or newly available match can be inserted.",
    authority:
      "The [skills/changed notification](../src/generated/app-server/v2/SkillsChangedNotification.ts) invalidates cached metadata. The open picker should reflect the refreshed enabled flags without another keystroke.",
    limits: "One catalog change while a matching prefix is typed. Choice order and rendering are not prescribed.",
  },
  histories: ["already matching", "first match", "disable a match", "remove last match", "replace a match"] as const,
  model: (change: SkillChange) => {
    const first = "$oracle-first";
    const next = "$oracle-next";
    const previous = change === "first match" ? [] : change === "disable a match" ? [first, next] : [first];
    const current = change === "already matching" ? [first, next] : change === "remove last match" ? [] : [next];
    return [
      { checkpoint: "before notification", value: previous },
      { checkpoint: "after notification", value: current },
      { checkpoint: "composer after choosing an available match", value: current.length ? `Use ${next}` : "Use $oracle" },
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
    {
      name: "a disabled skill still looks selectable",
      history: { enumerated: 2 },
      law: "live skills",
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "after notification" ? { ...entry, value: ["$oracle-first", "$oracle-next"] } : entry)),
    },
  ],
} satisfies OracleDefinition<SkillChange>;
