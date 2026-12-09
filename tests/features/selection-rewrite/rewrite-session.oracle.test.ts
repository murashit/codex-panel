import { setImmediate as settle } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { createActor } from "xstate";
import type { ClientRequestParams } from "../../../src/app-server/connection/rpc-messages";
import { generateSelectionRewrite } from "../../../src/features/selection-rewrite/app-server-adapter";
import { selectionRewriteMachine } from "../../../src/features/selection-rewrite/machine";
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
    "src/features/selection-rewrite/prompt.ts#buildSelectionRewritePrompt",
    "src/features/selection-rewrite/app-server-adapter.ts",
    "src/app-server/services/ephemeral-structured-turn.ts",
  ],
  async driver({ results, passage }, observe) {
    let server = structuredTurnServer();
    const requests: SelectionRewritePortRequest[] = [];
    const selection = passage === "long selection" ? `First selected.${"w".repeat(20_100)}Last selected.` : "Read [[Project]] next.";
    const before = passage === "long note" ? `Far from the target.${"x".repeat(30_000)}Immediately before. ` : "";
    const after = " Immediately after.";
    const note = before + selection + after;
    const session = createActor(selectionRewriteMachine, {
      input: {
        generateRewrite: (request) => {
          requests.push(request);
          return generateSelectionRewrite(server.runWithOptions, request);
        },
        runtimeSettings: () => ({ rewriteSelectionModel: "chosen-model", rewriteSelectionEffort: "high" }),
        input: {
          filePath: "note.md",
          originalText: selection,
          noteText: note,
          selectionOffsets: { from: before.length, to: before.length + selection.length },
          targetRange: { from: { line: 0, ch: before.length }, to: { line: 0, ch: before.length + selection.length } },
        },
      },
    }).start();
    observe("open Rewrite", session.getSnapshot().status === "active" && requests.length === 0);
    function record(checkpoint: string) {
      const { streamText, proposal } = session.getSnapshot().context;
      observe(checkpoint, [streamText, proposal?.replacementText ?? null]);
    }
    try {
      session.send({ type: "warning", message: "Please select the text again" });
      observe("warning", session.getSnapshot().context.message);
      for (const [index, result] of results.entries()) {
        if (result === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        server = structuredTurnServer();
        const instruction = index === 0 ? "Shorten the sentence." : "Remove the link and keep its label.";
        session.send({ type: "generate", instruction });
        session.send({ type: "generate", instruction: "duplicate submit" });
        await settle();
        observe("active attempts", requests.length);
        observe("previous failure cleared", session.getSnapshot().context.debugText == null);
        // The captured wire method identifies its generated request type.
        const sent = server.request.mock.calls.find(([method]) => method === "turn/start")?.[1] as
          | ClientRequestParams<"turn/start">
          | undefined;
        const thread = server.request.mock.calls.find(([method]) => method === "thread/start")?.[1] as
          | ClientRequestParams<"thread/start">
          | undefined;
        const policy = [
          thread?.developerInstructions,
          ...(sent?.input ?? []).flatMap((item) => (item.type === "text" ? [item.text] : [])),
        ].join("\n");
        const replacementSchema = expect.objectContaining({
          type: "object",
          required: expect.arrayContaining(["replacementText"]),
          properties: expect.objectContaining({ replacementText: expect.objectContaining({ type: "string" }) }),
          additionalProperties: false,
        });
        const delivered = sent?.input?.find((item) => item.type === "text")?.text ?? "";
        // Codex must receive a distinct editable passage and contextual material. Their
        // order, delimiters and exact excerpt size do not belong to the wire contract.
        const near = passage === "short note" ? note : `Immediately before. ${selection}${after}`;
        const aside = delivered.replace(selection, "");
        const omitted = /…|\.{3}|omitted|truncated/iu;
        const completeSelection =
          passage === "long selection" ? delivered.includes(selection) : delivered.replace(near, "").includes(selection);
        const relevantContext =
          passage === "long selection"
            ? !aside.includes(selection) && omitted.test(aside) && (aside.includes("First selected.") || aside.includes("Last selected."))
            : delivered.includes(near) &&
              (passage === "short note" || (!delivered.includes("Far from the target.") && omitted.test(delivered)));
        observe("submitted request", {
          destination: sent?.threadId ?? null,
          requestsReplacement: replacementSchema.asymmetricMatch(sent?.outputSchema),
          preserveMarkupUnlessAsked:
            /(?:preserv|keep|retain)[^.!?]*(?:Obsidian|wikilinks?)[^.!?]*(?:unless|except)[^.!?]*(?:ask|request|instruct)/i.test(policy),
          instructionIncluded: delivered.includes(instruction),
          completeSelection,
          relevantContext,
          model: sent?.model ?? null,
          effort: sent?.effort ?? null,
        });
        // A missing outbound turn is itself a failed submission, not a server that can send callbacks.
        if (!sent) return;
        if (index === 0) {
          const reject = vi.fn<(code: number, message: string) => void>();
          server.serverRequest(
            {
              id: 17,
              method: "item/tool/requestUserInput",
              params: {
                threadId: "thread",
                turnId: "turn",
                itemId: "question",
                questions: [{ id: "q", header: "Rewrite", question: "Which style?", isOther: false, isSecret: false, options: null }],
                isBlocking: true,
                autoResolutionMs: null,
              },
            },
            reject,
          );
          const replies = reject.mock.calls;
          observe("unexpected request rejected", replies.length === 1 && replies[0]?.[0] === -32601 && Boolean(replies[0]?.[1]?.trim()));
        }
        const status = () => session.getSnapshot().context.message;
        observe("generating", /generat/i.test(status()));
        try {
          server.emit({
            method: "item/reasoning/textDelta",
            params: { threadId: "thread", turnId: "turn", itemId: "reason", contentIndex: 0, delta: "thinking" },
          });
          observe("reasoning", /reason/i.test(status()));
          server.emit(agentDeltaNotification("thread", "turn", String(index)));
          requests[index - 1]?.onProgress?.({ type: "preview", text: "stale" });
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
        requests[index]?.onProgress?.({ type: "preview", text: "late" });
        record("settlement");
        if (result === "success" || result === "delete selection") {
          observe("progress status cleared", !session.getSnapshot().context.message);
        } else {
          const { message, debugText } = session.getSnapshot().context;
          const causeExplained =
            result === "timeout"
              ? /timed? ?out|deadline/i.test(message)
              : result === "process exit"
                ? /exit|stopped|terminated/i.test(message)
                : result === "interrupted"
                  ? /interrupt|cancel/i.test(message)
                  : result === "failure"
                    ? message.includes("retry")
                    : /invalid|malformed|no (answer|response)|not (return|valid)|missing|unexpected|unreadable|parse/i.test(message);
          observe("failure details", { causeExplained, rawOutput: debugText ?? null });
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
