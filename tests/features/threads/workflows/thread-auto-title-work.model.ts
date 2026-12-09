// A manual rename or archive retires generated work for that particular thread. Other threads remain
// eligible for their own pending titles.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "A pending title belongs to its originating thread and job. A confirmed title, archive, deletion or disposal retires it, including a suggestion still waiting to publish; another thread and a newer job remain independent. An unsuccessful generation can be retried.",
  authority: "docs/design.md — Which state wins",
  limits:
    "Two threads, including a finished suggestion waiting to save and one retired request that finishes during its replacement. A pending first-turn title uses its originating exchange after the panel switches; the native completion carries only the last answer or no items.",
};

export function expectedHistory({ id, event }: { id: string; event: string }) {
  if (event.startsWith("switch after")) return [["thread", "Orchard / Harvest"]];
  if (event === "retired suggestion finishes during its replacement") return [["thread", "Current title"]];
  if (event.endsWith("then retry")) return [["thread", "Retried title"]];
  return id === "thread" ? [] : [["thread", "Generated title"]];
}

export const definition = {
  id: "title.generation-ownership",
  law,
  histories: [
    ...["thread", "other"].flatMap((id) => ["rename", "archive", "delete", "rename during connection"].map((event) => ({ id, event }))),
    { id: "thread", event: "switch after summary" },
    { id: "thread", event: "switch after independent answer" },
    { id: "thread", event: "retired suggestion finishes during its replacement" },
    ...["empty then retry", "failure then retry", "dispose"].map((event) => ({ id: "thread", event })),
  ],
  model: expectedHistory,
  check: (history, trace, expected) => {
    return (
      differs("writes", "ownership", trace, [
        ...(history.event === "rename during connection" ? [{ checkpoint: "waiting to publish the generated title", value: true }] : []),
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
