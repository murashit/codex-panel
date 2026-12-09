// A confirmed name and availability are independent: restoring a named conversation does not clear its
// name, but an upsert of an unnamed conversation confirms both availability and absence of a name.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

type Step =
  | "name"
  | "listed with name"
  | "clear"
  | "blank name"
  | "listed without name"
  | "archive"
  | "restore"
  | "request"
  | "upsert during request";
export const definition = {
  id: "title.naming-eligibility",
  law: {
    statement:
      "Only an available conversation without a confirmed name may start automatic naming. Restoring availability does not discard its confirmed name.",
    authority: "docs/design.md — Which state wins; README — rename, archive and restore conversations.",
    limits:
      "One thread across rename, archive, restore and upsert facts. Each request observes generation and the resulting thread/name/set call; ownership of outstanding work is checked separately.",
  },
  histories: [
    ["name", "request", "archive", "request", "restore", "request"],
    ["listed with name", "request", "blank name", "archive", "request", "restore", "upsert during request"],
    ["listed with name", "request", "archive", "request", "listed without name", "upsert during request"],
    ["name", "request", "clear", "request"],
    ["archive", "request", "restore", "request"],
    ["archive", "request", "listed with name", "request"],
  ] satisfies Step[][],
  model: (steps: Step[]) => {
    let available = true,
      named = false,
      attempts = 0;
    return steps.flatMap((step) => {
      if (step === "archive") available = false;
      if (step === "restore" || step.startsWith("listed")) available = true;
      if (step === "name" || step === "listed with name") named = true;
      if (step === "clear" || step === "blank name" || step === "listed without name") named = false;
      if (step !== "request" && step !== "upsert during request") return [];
      if (available && !named) attempts++;
      return [
        {
          checkpoint: "after request",
          value: { generations: attempts, writes: Array.from({ length: attempts }, () => ["thread", "Generated"]) },
        },
      ];
    });
  },
  check: (_, trace, expected) => differs("writes", "eligibility", trace, expected) ?? pass,
  calibrations: [
    {
      name: "restoration overwrites a manual title",
      history: { enumerated: 0 },
      law: "eligibility",
      corrupt: (trace) => [
        ...trace.slice(0, -1),
        { checkpoint: "after request", value: { generations: 1, writes: [["thread", "Generated"]] } },
      ],
    },
  ],
} satisfies OracleDefinition<Step[]>;
