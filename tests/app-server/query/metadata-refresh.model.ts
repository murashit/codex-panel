import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Failure = "permissions" | "limits";
export const definition = {
  id: "metadata.partial-refresh",
  law: {
    statement:
      "Permission choices and the usage meter update independently. A failed refresh retains that resource’s last displayed values until recovery, including every previously reported usage window. A successful read replaces the set: windows no longer reported do not linger.",
    authority:
      "While checking [usage](../README.md#work-with-codex-in-obsidian), a failed read leaves the last usage windows visible. A successful read that omits a window removes it.",
    limits: "Two successful reads separated by one partial failure. Disallowed profiles never appear among the choices.",
  },
  histories: ["permissions", "limits"] as const,
  model: (failure: Failure) => {
    const initial = { "5h": "17%", "1w": "29%", monthly: "$9 / $100" };
    const updated = { "5h": "43%", "1w": "51%", monthly: "$37 / $100" };
    const recovered = { "5h": "62%", monthly: "$54 / $100" };
    return [
      { checkpoint: "initial display", value: { choices: [":first"], usage: initial } },
      {
        checkpoint: "partial refresh",
        value: {
          choices: [failure === "permissions" ? ":first" : ":second"],
          usage: failure === "limits" ? initial : updated,
        },
      },
      { checkpoint: "recovered", value: { choices: [":third"], usage: recovered } },
    ];
  },
  check: (_, trace, expected) => differs("updates", "display", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a failed limits refresh silently drops the weekly window",
      history: { enumerated: 1 },
      law: "display",
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "partial refresh"
            ? { ...entry, value: { ...(entry.value as object), usage: { "5h": "17%", monthly: "$9 / $100" } } }
            : entry,
        ),
    },
    {
      name: "a failed permission refresh clears the previous choices",
      history: { enumerated: 0 },
      law: "display",
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "partial refresh" ? { ...entry, value: { ...(entry.value as object), choices: [] } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<Failure>;
