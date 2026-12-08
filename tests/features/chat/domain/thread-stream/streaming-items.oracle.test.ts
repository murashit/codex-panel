import { oracleProperty } from "@tanstack/oracles";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import {
  appendDialogueDelta,
  appendTextStreamingDelta,
  appendToolOutputStreamingDelta,
} from "../../../../../src/features/chat/domain/thread-stream/streaming-items";
import { handlerForState } from "../../app-server/inbound/handler-fixture";
import { assistantDialogueFixture } from "../../support/dialogue";
import { activeRunningState } from "../../support/state";
import { sessionStreamItems } from "../../support/thread-stream";
import { toolItem } from "./streaming-items.fixture";
import { definition } from "./streaming-items.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/domain/thread-stream/streaming-items.ts",
    "src/features/chat/application/state/thread-stream.ts#reduceThreadStreamSlice",
  ],
  driver(chunks, observe) {
    let assistant: ThreadStreamItem | null = assistantDialogueFixture("rendered-assistant", "start", {
      sourceItemId: "assistant",
      dialogueState: "streaming",
      turnId: "turn",
    });
    // Codex can start streaming an answer before identifying it as a plan.
    let plan: ThreadStreamItem = appendDialogueDelta(toolItem("previous", "previous output"), {
      dialogueKind: "assistantResponse",
      itemId: "plan",
      turnId: "turn",
      delta: "",
    });
    let tool: ThreadStreamItem | null = null,
      progress: ThreadStreamItem | null = null;
    const handler = handlerForState(activeRunningState());
    try {
      for (const delta of chunks) {
        handler.handleNotification({
          method: "item/commandExecution/outputDelta",
          params: { threadId: "thread-active", turnId: "turn-active", itemId: "command", delta },
        });
        assistant = appendDialogueDelta(assistant, { dialogueKind: "assistantResponse", itemId: "assistant", turnId: "turn", delta });
        plan = appendDialogueDelta(plan, { dialogueKind: "proposedPlan", itemId: "plan", turnId: "turn", delta });
        // A late generic message must not recast the already-visible plan as an ordinary answer.
        plan = appendDialogueDelta(plan, { dialogueKind: "assistantResponse", itemId: "plan", turnId: "turn", delta: "unrelated" });
        progress = appendTextStreamingDelta(progress, "work", "turn", "Working", delta, "tool");
        tool = appendToolOutputStreamingDelta(tool, "tool", "turn", delta, "tool");
        // Out-of-kind deltas for an existing source cannot overwrite the content the reader already sees.
        tool = appendDialogueDelta(tool, { dialogueKind: "assistantResponse", itemId: "tool", turnId: "turn", delta: "unrelated" });
        progress = appendTextStreamingDelta(progress, "work", "turn", "Thinking", "unrelated", "reasoning");
        assistant = appendToolOutputStreamingDelta(assistant, "assistant", "turn", "unrelated", "tool");
        const dialogue = (item: ThreadStreamItem | null) =>
          item?.kind === "dialogue" ? [item.id, item.sourceItemId, item.dialogueKind, item.turnId, item.text] : null;
        observe("chunk", [
          sessionStreamItems(handler.currentState())
            .filter((row) => row.kind === "command")
            .map((row) => [row.id, row.output]),
          dialogue(assistant),
          dialogue(plan),
          progress.kind === "tool" ? [progress.id, progress.turnId, progress.text] : null,
          tool.kind === "tool" ? [tool.id, tool.sourceItemId, tool.turnId, tool.output] : null,
        ]);
      }
    } finally {
      handler.sessionActor.stop();
    }
  },
});
