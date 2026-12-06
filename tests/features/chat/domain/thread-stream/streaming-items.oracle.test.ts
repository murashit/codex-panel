import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { appendDialogueDelta, appendToolOutputStreamingDelta } from "../../../../../src/features/chat/domain/thread-stream/streaming-items";
import { assistantDialogueFixture } from "../../support/dialogue";
import { toolItem } from "./streaming-items.fixture";
import { expectedHistory } from "./streaming-items.model";

oracleProperty({
  id: "stream.chunk-boundaries",
  owns: ["src/features/chat/domain/thread-stream/streaming-items.ts"],
  law: {
    statement: "Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities.",
    authority: "Conversation stream delivery contract",
    limits: "Up to ten Unicode chunks per source.",
  },
  histories: {
    arbitrary: fc.array(fc.string({ unit: fc.constantFrom(...Array.from(new Set("<>/\na あ😀proposed_planWork"))), maxLength: 20 }), {
      minLength: 1,
      maxLength: 10,
    }),
    runs: 100,
    fixedSeeds: [119],
    fixed: [{ name: "split plan tag", history: ["<proposed_", "plan>\nWork", "\n</proposed_plan>"] }],
  },
  model: expectedHistory,
  driver(chunks, observe) {
    let assistant: ThreadStreamItem | null = assistantDialogueFixture("rendered-assistant", "start", {
      sourceItemId: "assistant",
      dialogueState: "streaming",
      turnId: "turn",
    });
    let plan: ThreadStreamItem | null = toolItem("previous", "previous output"),
      tool: ThreadStreamItem | null = null;
    for (const delta of chunks) {
      assistant = appendDialogueDelta(assistant, { dialogueKind: "assistantResponse", itemId: "assistant", turnId: "turn", delta });
      plan = appendDialogueDelta(plan, { dialogueKind: "proposedPlan", itemId: "plan", turnId: "turn", delta });
      tool = appendToolOutputStreamingDelta(tool, "tool", "turn", delta, "tool");
      const dialogue = (item: ThreadStreamItem | null) =>
        item?.kind === "dialogue" ? [item.id, item.sourceItemId, item.dialogueKind, item.turnId, item.text] : null;
      observe("chunk", [dialogue(assistant), dialogue(plan), [tool?.turnId, tool?.kind === "tool" ? tool.output : null]]);
    }
  },
  check: (_, trace, expected) => differs("chunk", "stream", trace, expected) ?? pass,
  calibrations: [
    {
      name: "final chunk lost",
      law: "stream",
      history: { fixed: "split plan tag" },
      corrupt: (t) => [...t.slice(0, -1), ...t.slice(1, 2)],
    },
  ],
});
