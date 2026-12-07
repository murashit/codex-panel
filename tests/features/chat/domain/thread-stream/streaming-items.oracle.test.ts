import { oracleProperty } from "@tanstack/oracles";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { appendDialogueDelta, appendToolOutputStreamingDelta } from "../../../../../src/features/chat/domain/thread-stream/streaming-items";
import { assistantDialogueFixture } from "../../support/dialogue";
import { toolItem } from "./streaming-items.fixture";
import { definition } from "./streaming-items.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/domain/thread-stream/streaming-items.ts"],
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
      observe("chunk", [
        dialogue(assistant),
        dialogue(plan),
        tool.kind === "tool" ? [tool.id, tool.sourceItemId, tool.turnId, tool.output] : null,
      ]);
    }
  },
});
