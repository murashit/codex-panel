import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities. Concurrent commands show only their own output in work details, even when a first chunk arrives before its start notification. Finishing one command does not mark its still-running neighbor complete.",
  authority:
    "Each [command output delta](../src/generated/app-server/v2/CommandExecutionOutputDeltaNotification.ts) identifies an item. Interleave two outputs and finish one command. The other must still show its own output and remain running.",
  limits:
    "One to ten chunks from a limited alphabet including Japanese text, emoji and plan markup through app-server notifications, including interleaved output for two commands before their full command records.",
};

export function expectedHistory(chunks: string[]) {
  let text = "";
  const history = chunks.map((chunk, index) => {
    text += chunk;
    return {
      checkpoint: "chunk",
      value: [
        [
          ["command", text],
          ["other-command", ".".repeat(index + 1)],
        ],
        [
          ["reply", "assistantResponse", text],
          ["plan", "proposedPlan", text],
        ],
        [["tool", text]],
      ],
    };
  });
  return [
    ...history,
    {
      checkpoint: "work before completion",
      value: [
        ["command", "running", text],
        ["other-command", "running", ".".repeat(chunks.length)],
      ],
    },
    {
      checkpoint: "work after completion",
      value: [
        ["command", "completed", text],
        ["other-command", "running", ".".repeat(chunks.length)],
      ],
    },
  ];
}

export const definition = {
  id: "stream.chunk-boundaries",
  law,
  histories: {
    arbitrary: fc.array(fc.string({ unit: fc.constantFrom(...Array.from(new Set("<>/\na あ😀proposed_planWork"))), maxLength: 20 }), {
      minLength: 1,
      maxLength: 10,
    }),
    states: ["plan tag spans a chunk boundary"],
    constructed: [
      {
        name: "plan tag spans a chunk boundary",
        enters: ["plan tag spans a chunk boundary"],
        build: (history) => ["<proposed_", "plan>", ...history.slice(0, 7), "</proposed_plan>"],
      },
    ],
    runs: 100,
    fixedSeeds: [119],
    fixed: [{ name: "split plan tag", history: ["<proposed_", "plan>\nWork", "\n</proposed_plan>"] }],
  },
  reached: (history) =>
    history.some((chunk, i) => chunk.endsWith("<proposed_") && history[i + 1]?.startsWith("plan>"))
      ? ["plan tag spans a chunk boundary"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("chunk", "stream", trace, expected) ?? pass,
  calibrations: [
    {
      name: "final chunk lost",
      law: "stream",
      history: { fixed: "split plan tag" },
      corrupt: (t) => t.filter((_row, index) => index !== t.length - 3),
    },
    {
      name: "other command marked completed too",
      law: "stream",
      history: { fixed: "split plan tag" },
      corrupt: (t) =>
        t.map((row) =>
          row.checkpoint === "work after completion"
            ? {
                ...row,
                value: (row.value as string[][]).map(([id, , output]) => [id, "completed", output]),
              }
            : row,
        ),
    },
  ],
} satisfies OracleDefinition<string[]>;
