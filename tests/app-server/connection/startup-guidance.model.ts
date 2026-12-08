import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const causes = ["no permitted login", "unrecognized startup failure", "required Windows sandbox", "obsolete approval policy"] as const;
type Cause = (typeof causes)[number];
export const definition = {
  id: "connection.startup-guidance",
  law: {
    statement:
      "When startup fails, a recognized configuration problem directs the user to the affected Codex setting. An unexplained exit directs the user to reconnect.",
    authority: "Maintainer decision on actionable startup guidance and supported Codex startup diagnostics.",
    limits: "One failed initialization. An unrecognized diagnostic may contain text resembling a known cause.",
  },
  histories: causes,
  model: (cause: Cause) => [
    {
      checkpoint: "recovery advice",
      value: {
        "no permitted login": "sign-in",
        "required Windows sandbox": "sandbox",
        "obsolete approval policy": "approval policy",
        "unrecognized startup failure": "reconnect",
      }[cause],
    },
  ],
  check: (_, trace, expected) => differs("startup", "recovery", trace, expected) ?? pass,
  calibrations: [
    {
      name: "ask the user to reconnect with the same blocking policy",
      law: "recovery",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "recovery advice", value: "reconnect" }],
    },
  ],
} satisfies OracleDefinition<Cause>;
