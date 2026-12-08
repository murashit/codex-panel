// A manual rename or archive retires generated work for that particular thread. Other threads remain
// eligible for their own pending titles.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "A manual title or archival prevents automatic naming for that thread. Clearing the title or restoring an unnamed thread permits naming again. Unrelated threads keep their pending work.",
  authority: "docs/design.md — Which state wins",
  limits: "Two threads and one in-flight generation.",
};

export function expectedHistory({ id, event }: { id: string; event: string }) {
  if (event === "name cleared" || event === "unarchived") return [["thread", "Generated title"]];
  if (event.endsWith("then retry")) return [["thread", "Retried title"]];
  return id === "thread" ? [] : [["thread", "Generated title"]];
}

export const definition = {
  id: "title.generation-ownership",
  law,
  histories: [
    ...["thread", "other"].flatMap((id) => ["rename", "archive"].map((event) => ({ id, event }))),
    ...["empty then retry", "failure then retry", "dispose", "name cleared", "unarchived"].map((event) => ({ id: "thread", event })),
  ],
  model: expectedHistory,
  check: (history, trace, expected) => {
    const blocked = history.event === "name cleared" || history.event === "unarchived";
    return (
      differs("writes", "ownership", trace, [
        ...(blocked ? [{ checkpoint: "generation while named or archived", value: false }] : []),
        { checkpoint: "writes", value: expected },
      ]) ?? pass
    );
  },
  calibrations: [
    {
      name: "generated title overwrites a manual rename",
      law: "ownership",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "writes", value: [["thread", "Generated title"]] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
