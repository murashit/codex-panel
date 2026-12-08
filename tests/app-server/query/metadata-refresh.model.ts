import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Failure = "permissions" | "limits";
export const definition = {
  id: "metadata.partial-refresh",
  law: {
    statement:
      "Permission choices and the usage meter update independently. A failed refresh retains that resource’s last displayed value until recovery.",
    authority: "Maintainer decision on permission suggestions and usage limits during a partial metadata refresh",
    limits: "Two successful reads separated by one partial failure. Disallowed profiles never appear among the choices.",
  },
  histories: ["permissions", "limits"] as const,
  model: (failure: Failure) => [
    { checkpoint: "initial display", value: { choices: [":first"], usage: "17%" } },
    {
      checkpoint: "partial refresh",
      value: {
        choices: [failure === "permissions" ? ":first" : ":second"],
        usage: failure === "limits" ? "17%" : "43%",
      },
    },
    { checkpoint: "recovered", value: { choices: [":third"], usage: "62%" } },
  ],
  check: (_, trace, expected) => differs("updates", "display", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a failed permission refresh clears the previous choices",
      history: { enumerated: 0 },
      law: "display",
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "partial refresh" ? { ...entry, value: { choices: [], usage: "43%" } } : entry)),
    },
  ],
} satisfies OracleDefinition<Failure>;
