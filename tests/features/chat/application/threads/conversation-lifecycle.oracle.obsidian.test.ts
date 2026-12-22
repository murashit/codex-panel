// @vitest-environment jsdom
/**
 * Reconnect preserves submission order, note references and streamed text. A restored follow-up remains
 * distinguishable from the original question.
 *
 * ```ts
 * history.loadLatest("thread", "refresh") // → overlapping saved turns do not duplicate a submission
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { chatThreadHistoryPageFromNewestFirstTurnsPage } from "../../../../../src/features/chat/app-server/mappers/thread-stream/turn-items";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../../support/app-server-records";
import { deferred } from "../../../../support/async";
import { setupViewConnectionHarness } from "../../host/view-connection-harness";
import { createThreadActivationFixture, resumeSnapshot } from "../../support/activation";
import { resumeSession } from "../../support/activation-event";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { assistantDelta, historyPage, sessionStreamItems } from "../../support/thread-stream";
import { replayReferencedSubmissions } from "./conversation-lifecycle.fixture";
import { definition } from "./conversation-lifecycle.model";

setupViewConnectionHarness();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/services/turns.ts#startTurn",
    "src/app-server/services/turns.ts#steerTurn",
    "src/features/chat/domain/thread-stream/local-dialogue-ids.ts#matchesOptimisticUserDialogue",
    "src/features/chat/domain/thread-stream/local-dialogue-ids.ts#isLocalSteerDialogueClientId",
    "src/features/chat/domain/thread-stream/history.ts",
    "src/features/chat/application/state/transitions.ts#activateThread",
    "src/features/chat/application/state/transitions.ts#reduceTurnCompletedTransition",
    "src/features/chat/application/state/thread-stream.ts#observeUserMessage",
    "src/features/chat/domain/thread-stream/updates.ts#userDialogueWithLocalContext",
    "src/features/chat/application/state/transitions.ts#reduceTurnStartedTransition",
    "src/features/chat/application/state/transitions.ts#reduceTurnOptimisticStartedTransition",
    "src/features/chat/application/state/thread-stream.ts#acknowledgeThreadStreamPrompt",
    "src/features/chat/application/state/thread-stream.ts#mergeHistoryPage",
    "src/features/chat/application/state/thread-stream.ts#initialChatThreadStreamState",
  ],
  driver: async (history, observe) => {
    if (typeof history === "string") {
      const { beforeReconnect, partialHistory, liveRows, reconnected, otherConversation, replayedSteering } =
        await replayReferencedSubmissions(history);
      observe("before reconnect", beforeReconnect);
      observe("after reading a partial history", partialHistory);
      if (liveRows) observe("live confirmation", liveRows);
      observe("after opening the conversation again", reconnected);
      observe("matching text in another conversation", otherConversation);
      if (replayedSteering) observe("steering in reopened work details", replayedSteering);
      return;
    }
    const { announceFirst, firstReceipt, firstSettlement } = history;
    const page = chatThreadHistoryPageFromNewestFirstTurnsPage({
      data: [
        appServerCompletedTurnFixture(
          [
            appServerUserMessageFixture("server", "Repeat", { clientId: "send" }),
            appServerAgentMessageFixture("summary", "Summary"),
            appServerAgentMessageFixture("answer", "A"),
          ],
          { id: "turn", status: "inProgress" },
        ),
        appServerCompletedTurnFixture([appServerUserMessageFixture("previous", "Repeat", { clientId: "prior" })], { id: "previous-turn" }),
      ],
      nextCursor: "older",
    });
    const { sessionActor, commands, host, readHistoryPage } = createThreadActivationFixture({
      response: resumeSnapshot("thread", { initialHistoryPage: page }),
    });
    const rows = () =>
      sessionStreamItems(sessionActor.getSnapshot()).map((item) =>
        item.kind === "dialogue"
          ? {
              speaker: item.role,
              text: item.text,
              files: item.referencedFiles?.map((file) => file.path) ?? [],
            }
          : { kind: item.kind },
      );
    try {
      resumeSession(sessionActor, "thread");
      const initial = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(initial.promise);
      const loading = host.history.loadLatest("thread", "refresh");
      const target = { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
      const item = localUserDialogueItemFromInput({
        id: "local-user-1",
        clientId: "send",
        text: "Repeat",
        codexInput: [{ type: "fileReference", name: "Design", path: "Projects/Design.md" }],
      });
      sessionActor.send({ type: "turn.optimistic-started", target, item });
      observe("submitted", rows());
      const server = userDialogueFixture("server", "Repeat", { turnId: "turn", clientId: "send", copyText: "Repeat" });
      const initialAnswer = assistantDialogueFixture("summary", "Summary", { turnId: "turn" });
      const publish = async () => {
        initial.resolve(
          historyPage({
            "previous-turn": [userDialogueFixture("previous", "Repeat", { clientId: "prior", copyText: "Repeat" })],
            turn: [server, initialAnswer],
          }),
        );
        await loading;
      };
      const ack = () => sessionActor.send({ type: "turn.start-acknowledged", target, turnId: "turn", anchorItemId: item.id });
      const announce = () => sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
      if (announceFirst) announce();
      const historyFirst = firstReceipt === "history";
      if (historyFirst) await publish();
      else ack();
      observe("first receipt", rows());
      if (historyFirst) ack();
      else await publish();
      observe("both receipts", rows());
      sessionActor.send({ type: "thread-stream.user-message-observed", item: server });
      const delta = (text: string) => sessionActor.send(assistantDelta({ itemId: "answer", turnId: "turn", delta: text }));
      delta("A");
      if (!announceFirst) announce();
      observe("streaming", rows());

      const obsolete = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(obsolete.promise);
      const oldRead = host.history.loadLatest("thread", "refresh");
      sessionActor.send({ type: "connection.scoped-cleared" });
      observe("disconnected", rows());
      observe("restored", await commands.ensureRestoredThreadLoaded());
      const older = deferred<ThreadHistoryPage>();
      readHistoryPage.mockImplementationOnce(async (_thread, cursor) => (cursor === "older" ? older.promise : null));
      const resumeOlder = host.history.loadOlder();
      older.resolve(historyPage({}));
      await resumeOlder;
      observe("older page available on restore", readHistoryPage.mock.lastCall?.[1] === "older");
      const pending = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(pending.promise);
      const refresh = host.history.loadLatest("thread", "refresh");
      obsolete.resolve(historyPage({}));
      await oldRead;
      await nextTask();
      observe("obsolete read", { rows: rows(), loading: sessionActor.getSnapshot().hasTag("loading-history") });
      delta("B");
      const complete = () => sessionActor.send({ type: "turn.completed", turnId: "turn", outcome: "completed", turnItems: [] });
      const finishRead = async () => {
        pending.resolve(page);
        await refresh;
      };
      if (firstSettlement === "refresh") await finishRead();
      else complete();
      const settlement = () => ({ rows: rows(), active: sessionActor.getSnapshot().context.activeTurn.turnId });
      observe("first settlement", settlement());
      if (firstSettlement === "refresh") complete();
      else await finishRead();
      observe("settled", settlement());
      readHistoryPage.mockImplementationOnce(async (thread, cursor) =>
        thread === "thread" && cursor === "older"
          ? historyPage({ oldest: [assistantDialogueFixture("old-answer", "Earlier answer", { turnId: "oldest" })] })
          : null,
      );
      await host.history.loadOlder();
      observe("older page after reconnect", rows());
    } finally {
      sessionActor.stop();
    }
  },
});
