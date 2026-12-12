import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "A private title or rewrite receives the last nonblank final answer, including an unclassified legacy answer. Commentary and partial answers never become the result, whether streamed or supplied in a completion snapshot.",
  authority:
    "Codex distinguishes [partial and final answers](../src/generated/app-server/MessagePhase.ts). A partial answer after a final one must leave the final result intact. For historical context see Codex 0.174, thread_state.rs, track_current_turn_event.",
  limits: "Up to twelve agent and plan items, with unrelated thread output and either acknowledgement order.",
};

const kinds = ["final", "legacy", "commentary", "partial", "plan"] as const;
type Kind = (typeof kinds)[number];
type History = { entries: { kind: Kind; text: string }[]; completionFirst: boolean };

export function expectedAnswer({ entries }: History) {
  const answer =
    entries
      .filter((e) => (e.kind === "final" || e.kind === "legacy") && e.text.trim())
      .at(-1)
      ?.text.trim() ?? null;
  return ["streamed", "snapshot"].map((checkpoint) => ({ checkpoint, value: answer }));
}

const entry = fc.record({ kind: fc.constantFrom(...kinds), text: fc.string() });

export const definition = {
  id: "rpc.structured-result",
  law,
  histories: {
    arbitrary: fc.record({ entries: fc.array(entry, { maxLength: 12 }), completionFirst: fc.boolean() }),
    states: ["completion before acknowledgement with trailing blank"],
    constructed: [
      {
        name: "completion before acknowledgement with trailing blank",
        enters: ["completion before acknowledgement with trailing blank"],
        build: (history) => ({
          completionFirst: true,
          entries: [...history.entries.slice(0, 10), { kind: "final", text: "answer" }, { kind: "final", text: " " }],
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [318],
    fixed: [
      {
        name: "only nonfinal messages contain plausible output",
        history: {
          entries: [
            { kind: "commentary", text: '{"title":"interim"}' },
            { kind: "partial", text: '{"title":"partial"}' },
          ],
          completionFirst: false,
        },
      },
      {
        name: "a legacy final answer survives a partial update",
        history: {
          entries: [
            { kind: "legacy", text: " final " },
            { kind: "partial", text: "draft" },
          ],
          completionFirst: true,
        },
      },
      {
        name: "plan and blank after final answer",
        history: {
          entries: [
            { kind: "final", text: " answer " },
            { kind: "plan", text: "plan" },
            { kind: "final", text: "  " },
          ],
          completionFirst: true,
        },
      },
    ],
  },
  reached: (history) =>
    history.completionFirst &&
    history.entries.at(-1)?.kind === "final" &&
    history.entries.at(-1)?.text.trim() === "" &&
    history.entries.some((item) => item.kind === "final" && item.text.trim())
      ? ["completion before acknowledgement with trailing blank"]
      : [],
  model: expectedAnswer,
  check: (_, trace, expected) => differs("answer", "answer", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a partial JSON answer becomes the result",
      law: "answer",
      history: { fixed: "only nonfinal messages contain plausible output" },
      corrupt: (trace) => [{ checkpoint: "streamed", value: '{"title":"partial"}' }, ...trace.slice(1)],
    },
    {
      name: "blank or plan replaces the answer",
      law: "answer",
      history: { fixed: "plan and blank after final answer" },
      corrupt: (t) => [{ checkpoint: "streamed", value: "plan" }, ...t.slice(1)],
    },
  ],
} as const satisfies OracleDefinition<Parameters<typeof expectedAnswer>[0]>;
