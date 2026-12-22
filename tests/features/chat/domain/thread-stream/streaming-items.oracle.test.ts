/**
 * Each stream item retains its identity and chunk order. Concurrent commands have separate output and
 * completion states.
 *
 * ```ts
 * handler.handleNotification(commandDelta) // → output received before the start remains with that command
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { detailView } from "../../../../../src/features/chat/ui/thread-stream/detail-view";
import { handlerForState } from "../../app-server/inbound/handler-fixture";
import { activeRunningState } from "../../support/state";
import { sessionStreamItems } from "../../support/thread-stream";
import { definition } from "./streaming-items.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/app-server/inbound/runtime-fact-adapter.ts#turnRuntimeFactFromNotification",
    "src/features/chat/domain/thread-stream/items.ts#RUNNING_EXECUTION_STATE",
    "src/features/chat/domain/thread-stream/streaming-items.ts",
    "src/features/chat/application/state/thread-stream.ts#reduceThreadStreamSlice",
  ],
  driver(chunks, observe) {
    const scope = { threadId: "thread-active", turnId: "turn-active" };
    const handler = handlerForState(activeRunningState());
    try {
      handler.handleNotification({
        method: "item/started",
        params: {
          ...scope,
          startedAtMs: 1,
          item: { type: "reasoning", id: "thinking", summary: ["Thinking"], content: [] },
        },
      });
      for (const delta of chunks) {
        handler.handleNotification({
          method: "item/commandExecution/outputDelta",
          params: { ...scope, itemId: "command", delta },
        });
        handler.handleNotification({
          method: "item/commandExecution/outputDelta",
          params: { ...scope, itemId: "other-command", delta: "." },
        });
        handler.handleNotification({
          method: "item/agentMessage/delta",
          params: { ...scope, itemId: "reply", delta },
        });
        handler.handleNotification({ method: "item/plan/delta", params: { ...scope, itemId: "plan", delta } });
        handler.handleNotification({ method: "item/mcpToolCall/progress", params: { ...scope, itemId: "tool", message: delta } });
        const rows = sessionStreamItems(handler.currentState());
        observe("chunk", [
          rows
            .filter((row) => row.kind === "command")
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((row) => [
              row.id,
              detailView(row, "/vault")
                .sections.flatMap((section) => (section.kind === "output" ? [section.body] : []))
                .join(""),
            ]),
          rows.flatMap((row) => (row.kind === "dialogue" ? [[row.id, row.dialogueKind, row.text]] : [])),
          rows.flatMap((row) => (row.kind === "tool" ? [[row.id, row.output]] : [])),
        ]);
      }
      const command = {
        type: "commandExecution" as const,
        id: "command",
        command: "pwd",
        cwd: "/vault",
        pluginId: null,
        scriptPath: null,
        processId: null,
        source: "agent" as const,
        commandActions: [],
        aggregatedOutput: null,
      };
      handler.handleNotification({
        method: "item/started",
        params: {
          ...scope,
          startedAtMs: 2,
          item: { ...command, status: "inProgress", exitCode: null, durationMs: null },
        },
      });
      const workStates = () =>
        sessionStreamItems(handler.currentState())
          .filter((row) => row.kind === "command")
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((row) => {
            const view = detailView(row, "/vault");
            return [row.id, view.state, view.sections.flatMap((section) => (section.kind === "output" ? [section.body] : [])).join("")];
          });
      observe("work before completion", workStates());
      handler.handleNotification({
        method: "item/completed",
        params: {
          ...scope,
          completedAtMs: 10,
          item: { ...command, status: "completed", exitCode: 0, durationMs: 10 },
        },
      });
      observe("work after completion", workStates());
    } finally {
      handler.sessionActor.stop();
    }
  },
});
