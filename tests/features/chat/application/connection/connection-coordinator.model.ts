// Begin a second initialization after invalidation. Delivering the first result last must leave the
// metadata of the live context visible.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "An initialization retired by invalidation cannot publish status or metadata over its successor. The panel reports whether the current connection is starting, connected or failed.",
  authority: "Runtime context ownership in docs/design.md",
  limits: "Both settlement orders and success or failure for each context.",
};

type History = { currentFirst: boolean; currentFails: boolean; obsoleteFails: boolean };
export function expectedHistory({ currentFirst, currentFails }: History) {
  let status = "connecting";
  let current: string | null = null;
  return (currentFirst ? ["current", "obsolete"] : ["obsolete", "current"]).map((checkpoint) => {
    if (checkpoint === "current") {
      current = currentFails ? null : "/current";
      status = currentFails ? "failed" : "connected";
    }
    return { checkpoint, value: { home: current, status } };
  });
}

export const definition = {
  id: "connection.context-generation",
  law,
  histories: [true, false].flatMap((currentFirst) =>
    [false, true].flatMap((currentFails) => [false, true].map((obsoleteFails) => ({ currentFirst, currentFails, obsoleteFails }))),
  ),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "connection.context-generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired context replaces metadata",
      law: "connection.context-generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((e) => (e.checkpoint === "obsolete" ? { ...e, value: { home: "/obsolete", status: "connected" } } : e)),
    },
  ],
} satisfies OracleDefinition<History>;
