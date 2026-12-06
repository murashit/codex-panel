import { setImmediate as nextTask } from "node:timers/promises";
import { expect, it } from "vitest";
import { chatThreadHistoryPageFromNewestFirstTurnsPage } from "../../../../../src/features/chat/app-server/mappers/thread-stream/turn-items";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../../support/app-server-records";
import { deferred } from "../../../../support/async";
import { createThreadActivationFixture, resumeSnapshot } from "../../support/activation";
import { resumedThreadFixture } from "../../support/activation-event";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { assistantDelta, historyPage, sessionStreamItems } from "../../support/thread-stream";

const earlier = ["previous", "Repeat", "previous-turn"];
const submitted = ["server", "Repeat", "turn"];
const fromHistory = [earlier, submitted, ["summary", "Summary", "turn"]];
const answer = (text: string) => ["answer", text, "turn"];

it.each([
  { firstReceipt: "history", firstSettlement: "refresh" },
  { firstReceipt: "history", firstSettlement: "completion" },
  { firstReceipt: "ack", firstSettlement: "refresh" },
  { firstReceipt: "ack", firstSettlement: "completion" },
])(
  "preserves a conversation across reconnect ($firstReceipt first, then $firstSettlement first)",
  async ({ firstReceipt, firstSettlement }) => {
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
      sessionStreamItems(sessionActor.getSnapshot()).map((item) => [item.id, "text" in item ? item.text : null, item.turnId ?? null]);
    try {
      sessionActor.send(resumedThreadFixture("thread"));
      const initial = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(initial.promise);
      const loading = host.history.loadLatest();
      const target = { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
      const item = localUserDialogueItemFromInput({ id: "local-user-1", clientId: "send", text: "Repeat", codexInput: [] });
      sessionActor.send({ type: "turn.optimistic-started", target, item });
      expect(rows()).toEqual([["local-user-1", "Repeat", null]]);
      const server = userDialogueFixture("server", "Repeat", { turnId: "turn", clientId: "send" });
      const initialAnswer = assistantDialogueFixture("summary", "Summary", { turnId: "turn" });
      const publish = async () => {
        initial.resolve(
          historyPage({
            "previous-turn": [userDialogueFixture("previous", "Repeat", { clientId: "prior" })],
            turn: [server, initialAnswer],
          }),
        );
        await loading;
      };
      const ack = () => sessionActor.send({ type: "turn.start-acknowledged", target, turnId: "turn", anchorItemId: item.id });
      const historyFirst = firstReceipt === "history";
      if (historyFirst) await publish();
      else ack();
      expect(rows()).toEqual(historyFirst ? fromHistory : [["local-user-1", "Repeat", "turn"]]);
      expect(sessionActor.getSnapshot().context.threadStream.activeSegment?.items).toEqual(
        historyFirst ? [server, initialAnswer] : [{ ...item, turnId: "turn" }],
      );
      if (historyFirst) ack();
      else await publish();
      expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
        expect.objectContaining({ id: "previous", text: "Repeat", turnId: "previous-turn" }),
        server,
        initialAnswer,
      ]);
      sessionActor.send({ type: "thread-stream.user-message-observed", item: server });
      const delta = (text: string) => sessionActor.send(assistantDelta({ itemId: "answer", turnId: "turn", delta: text }));
      delta("A");
      expect(rows()).toEqual([...fromHistory, answer("A")]);

      const obsolete = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(obsolete.promise);
      const oldRead = host.history.loadLatest();
      sessionActor.send({ type: "connection.scoped-cleared" });
      expect(rows()).toEqual([...fromHistory, answer("A")]);
      await expect(commands.ensureRestoredThreadLoaded()).resolves.toBe(true);
      const pending = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(pending.promise);
      const refresh = host.history.loadLatest();
      obsolete.resolve(historyPage({}));
      await oldRead;
      await nextTask();
      expect(rows()).toEqual([...fromHistory, answer("A")]);
      expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(true);

      delta("B");
      const complete = () => sessionActor.send({ type: "turn.completed", turnId: "turn", outcome: "completed", turnItems: [] });
      const finishRead = async () => {
        pending.resolve(page);
        await refresh;
      };
      if (firstSettlement === "refresh") await finishRead();
      else complete();
      expect(rows()).toEqual([...fromHistory, answer("AB")]);
      expect(sessionActor.getSnapshot().context.activeTurn.turnId).toBe(firstSettlement === "refresh" ? "turn" : null);
      if (firstSettlement === "refresh") complete();
      else await finishRead();
      expect(rows()).toEqual([...fromHistory, answer("AB")]);
      expect(sessionActor.getSnapshot().context.activeTurn.turnId).toBeNull();
    } finally {
      sessionActor.stop();
    }
  },
);
