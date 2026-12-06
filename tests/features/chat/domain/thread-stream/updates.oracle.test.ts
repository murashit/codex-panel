import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { transcriptFromItems } from "../../support/transcript";
import { commandItem } from "./updates.fixture";
import { expectedHistory } from "./updates.model";

oracleProperty({
  id: "stream.upsert",
  owns: ["src/features/chat/domain/thread-stream/transcript.ts", "src/features/chat/domain/thread-stream/updates.ts"],
  law: {
    statement: "An upsert preserves order and unrelated identities and retains partial output when completion omits it.",
    authority: "Conversation item update contract",
    limits: "Up to twelve existing distinct IDs and one completion.",
  },
  histories: {
    arbitrary: fc.record({
      ids: fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 12 }),
      targetId: fc.integer({ min: 0, max: 20 }),
      previousOutput: fc.string({ maxLength: 20 }),
      nextOutput: fc.string({ maxLength: 20 }),
    }),
    runs: 100,
    fixedSeeds: [390],
    fixed: [
      { name: "completion omits output", history: { ids: [1], targetId: 1, previousOutput: "partial", nextOutput: "" } },
      { name: "completion replaces output", history: { ids: [1], targetId: 1, previousOutput: "partial", nextOutput: "complete" } },
    ],
  },
  model: expectedHistory,
  driver({ ids, targetId, previousOutput, nextOutput }, observe) {
    const items = ids.map((id) => ({ ...commandItem(String(id), "Running"), output: id === targetId ? previousOutput : "" }));
    const next = { ...commandItem(String(targetId), "Completed"), output: nextOutput, executionState: "completed" as const };
    const result = transcriptFromItems(items).upsert(next).items;
    const target = result.find((item) => item.id === String(targetId));

    observe("upsert", [
      result.map((item) => item.id),
      target?.kind === "command" ? target.statusLabel : null,
      target?.executionState,
      target?.kind === "command" ? target.output : null,
      items.filter((item) => item.id !== String(targetId)).every((original) => result.find((item) => item.id === original.id) === original),
    ]);
  },
  check: (_, trace, expected) => differs("upsert", "upsert", trace, [{ checkpoint: "upsert", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "empty completion erases partial text",
      law: "upsert",
      history: { fixed: "completion omits output" },
      corrupt: () => [{ checkpoint: "upsert", value: [["1"], "Completed", "completed", "", true] }],
    },
  ],
});
