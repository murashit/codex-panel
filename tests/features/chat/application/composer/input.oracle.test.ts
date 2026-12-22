/**
 * Sending claims only the submitted text. A refusal restores it ahead of later typing, and an echoed
 * follow-up appears once.
 *
 * ```ts
 * submitComposer(host) // → typing during the send remains in the composer
 * ```
 */
import { setImmediate as deliver } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { AppServerRpcError } from "../../../../../src/app-server/connection/json-rpc-client";
import { createChatAppServerGateway } from "../../../../../src/features/chat/app-server/session-gateway";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { submitComposer } from "../../../../../src/features/chat/application/submission/composer-submit-command";
import { createThreadCommands } from "../../../../../src/features/chat/application/threads/thread-commands";
import type { UserInput } from "../../../../../src/generated/app-server/v2/UserInput";
import { connectedClient } from "../../../../app-server/connection/fake-transport";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { createInput, resumeComposerThread } from "../../support/composer-input-fixture";
import { userDialogueFixture } from "../../support/dialogue";
import { sessionStreamItems } from "../../support/thread-stream";
import { projectThreadStream, threadStreamDependenciesFixture } from "../../support/thread-stream-dependencies";
import { completed, createHost, setup } from "../submission/submission-workflow.fixture";
import { hostMock, turnItems } from "../threads/thread-commands.fixture";
import { definition } from "./input.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/composer/input.ts#ComposerInput.claimInput",
    "src/features/chat/application/state/actor.ts#requestOperation",
    "src/features/chat/application/slash-commands/execute.ts#executePanelSlashCommand",
    "src/features/chat/application/slash-commands/catalog.ts#activePanelOperationForSlashCommand",
    "src/features/chat/application/slash-commands/execute-context.ts#executeGoalCommand",
    "src/features/chat/application/slash-commands/execute-thread.ts#resume",
    "src/features/chat/application/slash-commands/execute-thread.ts#rollback",
    "src/app-server/services/turns.ts#steerTurn",
    "src/features/chat/application/submission/input-claim.ts",
    "src/features/chat/application/submission/submission-workflow.ts#runSubmission",
    "src/features/chat/application/submission/submission-workflow.ts#startTurn",
    "src/features/chat/application/submission/submission-workflow.ts#steerTurn",
    "src/features/chat/application/state/thread-stream.ts#removePendingSteer",
  ],
  async driver(history, observe) {
    if (history === "follow-up could not be sent") {
      const { client, transport } = await connectedClient();
      const gateway = createChatAppServerGateway({ vaultPath: "/vault", currentClient: () => client, recordThreadSubscription: vi.fn() });
      const { host, sessionActor, dispose } = createHost({ turnPort: gateway.turn });
      try {
        resumeComposerThread(sessionActor, "A");
        sessionActor.send({ type: "turn.started", threadId: "A", turnId: "running" });
        host.composer.setDraft("Correction");
        const reason = "The connection closed before sending";
        transport.sendError = new Error(reason);
        await submitComposer(host);
        observe("after local refusal", {
          draft: host.composer.draft,
          reasonShown: vi.mocked(host.addSystemMessage).mock.calls.some(([message]) => message.includes(reason)),
        });
        transport.sendError = null;
        const retry = submitComposer(host);
        await deliver();
        const requests = transport.sent.flatMap((message) => ("method" in message && message.method === "turn/steer" ? [message] : []));
        for (const request of requests) transport.emitLine({ id: request.id, result: { turnId: "running" } });
        await retry;
        observe(
          "retried follow-up",
          requests.map(({ params }) => ({
            thread: params.threadId,
            turn: params.expectedTurnId,
            text: params.input.find((item) => item.type === "text")?.text,
          })),
        );
      } finally {
        client.disconnect();
        dispose();
      }
      return;
    }
    if (history === "follow-up delivery unknown" || history === "follow-up refused" || history === "leave before follow-up refusal") {
      const { host, sessionActor, startTurn, steerTurn, dispose } = createHost();
      const stayed = history !== "leave before follow-up refusal";
      const view = threadStreamDependenciesFixture();
      const correctionCount = () =>
        projectThreadStream(sessionActor.getSnapshot(), view).blocks.reduce(
          (count, block) =>
            count +
            (block.kind === "text"
              ? Number(block.view.body === "Correction")
              : block.kind === "activityGroup"
                ? block.items.filter((item) => item.type === "steering" && item.text === "Correction").length
                : 0),
          0,
        );
      const reply = deferred<Awaited<ReturnType<typeof host.turnPort.steerTurn>>>();
      steerTurn.mockReturnValueOnce(reply.promise);
      try {
        resumeComposerThread(sessionActor, "A");
        sessionActor.send({ type: "turn.started", threadId: "A", turnId: "running" });
        host.composer.setDraft("Correction");
        const sending = submitComposer(host).then(
          () => true,
          () => false,
        );
        await deliver();
        observe("pending follow-up visible", correctionCount() > 0);
        if (!stayed) {
          sessionActor.send({ type: "active-thread.cleared" });
          resumeComposerThread(sessionActor, "B");
        }
        host.composer.setDraft(stayed ? "Next thought" : "Question for B");
        if (history === "follow-up delivery unknown") {
          reply.resolve({ kind: "delivery-unknown" });
          await sending;
          observe("draft after uncertain delivery", host.composer.draft);
          await submitComposer(host);
          const next = steerTurn.mock.calls[1]?.[0];
          const clientId = steerTurn.mock.calls[0]?.[0].clientUserMessageId;
          for (let replay = 0; replay < 2; replay++)
            sessionActor.send({
              type: "thread-stream.user-message-observed",
              item: userDialogueFixture("server-correction", "Correction", { clientId, turnId: "running" }),
            });
          sessionActor.send({ type: "turn.completed", turnId: "running", outcome: "completed", turnItems: [] });
          const input: readonly UserInput[] = next?.input ?? [];
          observe("next send and echoed follow-up", {
            thread: next?.threadId,
            text: input.find((item) => item.type === "text")?.text,
            corrections: correctionCount(),
          });
          return;
        }
        const reason = "The correction was refused";
        reply.resolve({ kind: "failed", error: new Error(reason) });
        const settled = await sending;
        observe("after follow-up refusal", {
          settled,
          draft: host.composer.draft,
          errorShown: vi.mocked(host.addSystemMessage).mock.calls.some(([text]) => typeof text === "string" && text.includes(reason)),
          correctionVisible: correctionCount() > 0,
        });
        await submitComposer(host);
        const request = stayed ? steerTurn.mock.calls[1]?.[0] : startTurn.mock.calls[0]?.[0];
        const input: readonly UserInput[] = request?.input ?? [];
        observe("send current draft", {
          thread: request?.threadId,
          turn: request?.turnId ?? null,
          text: input.find((item) => item.type === "text")?.text,
        });
      } finally {
        dispose();
      }
      return;
    }
    if (history === "fork send refused" || history === "leave before fork refusal") {
      const { host, sessionActor, startTurn, archiveSource, forkThread } = setup();
      const stayed = history === "fork send refused";
      const rejection = deferred<never>();
      const began = deferred();
      startTurn.mockImplementationOnce(() => {
        began.resolve();
        return rejection.promise;
      });
      try {
        host.composer.setDraft("original");
        const sending = submitComposer(host);
        await Promise.race([began.promise, sending]);
        if (!startTurn.mock.calls.length) {
          observe("after server refusal", "no request was sent");
          return;
        }
        if (!stayed) {
          sessionActor.send({ type: "active-thread.cleared" });
          resumeComposerThread(sessionActor, "other");
        }
        host.composer.setDraft(stayed ? "later" : "other draft");
        const reason = "The server refused this turn";
        rejection.reject(new AppServerRpcError("turn/start", { code: -32000, message: reason }));
        await sending;
        observe("after server refusal", {
          destination: activeThreadId(sessionActor.getSnapshot()),
          draft: host.composer.draft,
          refusalShown: vi
            .mocked(host.addSystemMessage)
            .mock.calls.some(([message]) => typeof message === "string" && message.includes(reason)),
          submittedRow: sessionStreamItems(sessionActor.getSnapshot()).some(
            (row) => row.kind === "dialogue" && row.role === "user" && row.text === "original",
          ),
          archived: archiveSource.mock.calls.length,
        });
        const accepted = deferred<{ turnId: string }>();
        const resent = deferred();
        startTurn.mockImplementationOnce(() => {
          resent.resolve();
          return accepted.promise.then(completed);
        });
        const retry = submitComposer(host);
        await Promise.race([resent.promise, retry]);
        const request = startTurn.mock.calls[1]?.[0];
        const retryInput: readonly UserInput[] = request?.input ?? [];
        observe("retry awaiting acceptance", {
          destination: request?.threadId,
          text: retryInput.find((item) => item.type === "text")?.text,
          archived: archiveSource.mock.calls.length,
        });
        accepted.resolve({ turnId: "accepted" });
        await retry;
        observe("after retry", { created: forkThread.mock.calls.length, archived: archiveSource.mock.calls.length });
      } finally {
        sessionActor.stop();
      }
      return;
    }
    if (history === "edit current goal" || history === "send accepted" || history === "send refused") {
      const gate = deferred<boolean>();
      const { host, sessionActor, startTurn, dispose } = createHost({ ensureConnected: () => gate.promise });
      try {
        resumeComposerThread(sessionActor, "A");
        host.composer.setDraft(history === "edit current goal" ? "/goal edit" : "first message");
        if (history === "send refused") startTurn.mockRejectedValue(new Error("Message was not sent"));
        const sending = submitComposer({
          ...host,
          goals: { ...host.goals, activeGoal: () => threadGoalFixture({ objective: "Current objective" }) },
        });
        await deliver();
        host.composer.setDraft("next question");
        gate.resolve(true);
        await sending;
        observe("draft after operation", host.composer.draft);
      } finally {
        dispose();
      }
      return;
    }
    if (history === "rollback") {
      const thread = hostMock({ items: turnItems(), activeThread: { id: "source" } });
      const { host, dispose } = createHost({ sessionActor: thread.sessionActor });
      try {
        host.composer.setDraft("/rollback");
        const gate = deferred();
        const sending = submitComposer({
          ...host,
          threadCommands: createThreadCommands({
            ...thread,
            openForkDraft: async (preparation, inNewPanel) => {
              await gate.promise;
              await thread.openForkDraft(preparation, inNewPanel);
            },
          }),
        });
        await deliver();
        host.composer.setDraft("next question");
        gate.resolve();
        await sending;
        observe("replacement draft", host.composer.draft);
      } finally {
        dispose();
      }
      return;
    }
    if (history === "resume intended" || history === "open other") {
      const { host, sessionActor, startTurn, dispose } = createHost();
      try {
        resumeComposerThread(sessionActor, "A");
        const gate = deferred();
        let requested = "";
        host.composer.setDraft("/resume Research");
        const sending = submitComposer({
          ...host,
          listedThreads: () => [panelThreadFixture({ id: "B", name: "Research" })],
          resumeThread: async (id) => {
            requested = id;
            await gate.promise;
          },
        });
        await deliver();
        host.composer.setDraft("next question");
        resumeComposerThread(sessionActor, history === "resume intended" ? requested : "C");
        observe("draft in opened conversation", [activeThreadId(sessionActor.getSnapshot()), host.composer.draft]);
        if (history === "open other") {
          host.composer.setDraft("question for C");
          await submitComposer(host);
          observe(
            "sent before resume finished",
            startTurn.mock.calls.map(([request]) => request.threadId),
          );
        }
        gate.resolve();
        await sending;
        observe("after command settles", host.composer.draft);
      } finally {
        dispose();
      }
      return;
    }
    const { input, dispose } = createInput();
    try {
      input.setDraft("first message");
      const claim = await input.claimSubmission();

      observe("claim", [claim?.text, input.draft]);
      input.setDraft("next message");
      claim?.settle("accepted");
      observe("next", input.draft);
      const nextClaim = await input.claimSubmission();
      claim?.settle("failed");
      claim?.adoptPanelTarget("obsolete");
      const duplicate = await input.claimTextSubmission("duplicate");
      observe("exclusive claim", { duplicateRefused: duplicate === null, draft: input.draft });
      input.setDraft("later message");
      nextClaim?.settle(history);
      observe("settled", input.draft);
      const nextSend = await input.claimSubmission();
      observe("next send", nextSend?.text);
      nextSend?.settle("accepted");
    } finally {
      dispose();
    }
  },
});
