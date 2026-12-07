import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedAnswer({ entries }: { entries: { kind: string; text: string }[]; completionFirst: boolean }) {
  const answer =
    entries
      .filter((e) => e.kind === "agent" && e.text.trim())
      .at(-1)
      ?.text.trim() ?? null;
  return ["streamed", "snapshot"].map((checkpoint) => ({ checkpoint, value: answer }));
}

const entry = fc.record({ kind: fc.constantFrom("agent", "plan"), text: fc.string() });

export const definition = {
  id: "rpc.structured-result",
  law: {
    statement:
      "The final nonblank agent answer is identical whether delivered as items or a completion snapshot, including completion before acknowledgement.",
    authority: "Private structured turn output contract",
    limits: "Up to twelve items, unrelated thread output and both acknowledgement orders.",
  },
  histories: {
    arbitrary: fc.record({ entries: fc.array(entry, { maxLength: 12 }), completionFirst: fc.boolean() }),
    runs: 100,
    fixedSeeds: [318],
    fixed: [
      {
        name: "plan and blank after final answer",
        history: {
          entries: [
            { kind: "agent", text: " answer " },
            { kind: "plan", text: "plan" },
            { kind: "agent", text: "  " },
          ],
          completionFirst: true,
        },
      },
    ],
  },
  model: expectedAnswer,
  check: (_, trace, expected) => differs("answer", "answer", trace, expected) ?? pass,
  calibrations: [
    {
      name: "blank or plan replaces the answer",
      law: "answer",
      history: { fixed: "plan and blank after final answer" },
      corrupt: (t) => [{ checkpoint: "streamed", value: "plan" }, ...t.slice(1)],
    },
  ],
} as const satisfies OracleDefinition<Parameters<typeof expectedAnswer>[0]>;
