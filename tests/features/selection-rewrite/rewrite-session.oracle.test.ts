import { setImmediate as settle } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { type ActorRefFrom, createActor } from "xstate";
import type { ClientRequestParams } from "../../../src/app-server/connection/rpc-messages";
import { generateSelectionRewrite } from "../../../src/features/selection-rewrite/app-server-adapter";
import type { SelectionRewritePortRequest } from "../../../src/features/selection-rewrite/port";
import { structuredTurnServer } from "../../app-server/services/structured-turn-server";
import { agentDeltaNotification, turnCompletedNotification } from "../../app-server/services/turn-notifications";
import { appServerAgentMessageFixture, appServerCompletedTurnFixture } from "../../support/app-server-records";
import { definition } from "./rewrite-session.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/selection-rewrite/machine.ts",
    "src/features/selection-rewrite/app-server-adapter.ts",
    "src/app-server/services/ephemeral-structured-turn.ts",
  ],
  async driver(results, observe) {
    let server = structuredTurnServer();
    const requests: SelectionRewritePortRequest[] = [];
    const position = { line: 0, ch: 0 };
    let session: ActorRefFrom<typeof import("../../../src/features/selection-rewrite/machine").selectionRewriteMachine>;
    try {
      const { selectionRewriteMachine } = await import("../../../src/features/selection-rewrite/machine");
      session = createActor(selectionRewriteMachine, {
        input: {
          generateRewrite: (request) => {
            requests.push(request);
            return generateSelectionRewrite(server.runWithOptions, request);
          },
          runtimeSettings: () => ({ rewriteSelectionModel: "chosen-model", rewriteSelectionEffort: "high" }),
          input: {
            filePath: "note.md",
            originalText: "selected line",
            noteText: "selected line and its surroundings",
            selectionOffsets: { from: 0, to: 13 },
            targetRange: { from: position, to: { line: 0, ch: 13 } },
          },
        },
      }).start();
    } catch {
      observe("open Rewrite", false);
      return;
    }
    const ready = session.getSnapshot()?.value === "editing";
    observe("open Rewrite", ready);
    if (!ready) {
      session.stop();
      return;
    }
    function record(checkpoint: string) {
      const { value, context } = session.getSnapshot();
      observe(checkpoint, [value, context.streamText, context.proposal?.replacementText ?? null]);
    }
    try {
      session.send({ type: "warning", message: "Please select the text again" });
      observe("warning", session.getSnapshot().context.message);
      for (const [index, result] of results.entries()) {
        if (result === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        server = structuredTurnServer();
        session.send({ type: "generate", instruction: `User instruction ${index}` });
        session.send({ type: "generate", instruction: "duplicate submit" });
        await settle();
        observe("active attempts", requests.length);
        observe("previous failure cleared", session.getSnapshot().context.debugText == null);
        // The captured wire method identifies its generated request type.
        const sent = server.request.mock.calls.find(([method]) => method === "turn/start")?.[1] as
          | ClientRequestParams<"turn/start">
          | undefined;
        const replacementSchema = expect.objectContaining({
          type: "object",
          required: expect.arrayContaining(["replacementText"]),
          properties: expect.objectContaining({ replacementText: expect.objectContaining({ type: "string" }) }),
          additionalProperties: false,
        });
        observe("submitted request", {
          destination: sent?.threadId ?? null,
          requestsReplacement: replacementSchema.asymmetricMatch(sent?.outputSchema),
          instructionIncluded:
            sent?.input?.some(
              (item) =>
                item.type === "text" &&
                item.text?.includes(`User instruction ${index}`) &&
                item.text.includes("selected line") &&
                item.text.includes("and its surroundings"),
            ) ?? false,
          model: sent?.model ?? null,
          effort: sent?.effort ?? null,
        });
        const status = () => session.getSnapshot().context.message;
        observe("generating", /generat/i.test(status()));
        try {
          server.emit({
            method: "item/reasoning/textDelta",
            params: { threadId: "thread", turnId: "turn", itemId: "reason", contentIndex: 0, delta: "thinking" },
          });
          observe("reasoning", /reason/i.test(status()));
          server.emit(agentDeltaNotification("thread", "turn", String(index)));
          requests[index - 1]?.onProgress({ type: "preview", text: "stale" });
        } catch {
          observe("progress unavailable", true);
          return;
        }
        observe("writing", /writ/i.test(status()));
        record("progress");
        const output =
          result === "malformed"
            ? "raw response"
            : JSON.stringify({
                replacementText: result === "wrong type" ? 42 : result === "delete selection" ? "" : `replacement ${index}`,
              });
        const terminal =
          result === "failure"
            ? appServerCompletedTurnFixture([], {
                status: "failed",
                error: { message: "retry", codexErrorInfo: null, additionalDetails: null, misalignment: null },
              })
            : appServerCompletedTurnFixture([appServerAgentMessageFixture("answer", output)]);
        if (result === "timeout") {
          await vi.runOnlyPendingTimersAsync();
          vi.useRealTimers();
        } else if (result === "process exit") server.emitExit();
        else if (result === "interrupted")
          server.emit(turnCompletedNotification("thread", appServerCompletedTurnFixture([], { status: "interrupted", error: null })));
        else if (result === "no answer") server.emit(turnCompletedNotification("thread", appServerCompletedTurnFixture([])));
        else server.emit(turnCompletedNotification("thread", terminal));
        await settle();
        requests[index]?.onProgress({ type: "preview", text: "late" });
        record("settlement");
        if (result === "success" || result === "delete selection") {
          observe("progress status cleared", !session.getSnapshot().context.message);
        } else {
          const { message, debugText } = session.getSnapshot().context;
          if (result === "timeout" || result === "process exit") {
            observe(
              "failure identifies cause",
              (result === "timeout" ? /timed? ?out|deadline/i : /exit|stopped|terminated/i).test(message),
            );
          } else observe("failure details", { message, rawOutput: debugText ?? null });
        }
      }
      server = structuredTurnServer();
      session.send({ type: "generate", instruction: "one more change" });
      await settle();
      session.stop();
      await settle();
      observe("closing cancels generation", server.disconnect.mock.calls.length > 0);
      server.emit(
        turnCompletedNotification(
          "thread",
          appServerCompletedTurnFixture([appServerAgentMessageFixture("late", "discard this late result")]),
        ),
      );
      await settle();
    } finally {
      if (vi.isFakeTimers()) vi.useRealTimers();
      session.stop();
    }
  },
});
