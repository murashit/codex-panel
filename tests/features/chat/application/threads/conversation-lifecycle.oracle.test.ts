import { setImmediate as nextTask } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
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

import { expectedTrace, type History } from "./conversation-lifecycle.model";

oracleProperty({
  id: "conversation.reconnect",
  owns: ["src/features/chat/domain/thread-stream/local-dialogue-ids.ts#matchesOptimisticUserDialogue"],
  law: {
    statement: "A reconnect preserves distinct submissions, canonical identities and streamed text through late history and completion.",
    authority: "docs/design.md: keep conversation items recognizable as they move from a live response into history; PRs #386 and #387.",
    limits: "One reconnect, two equal-text submissions, both receipt orders and both settlement orders.",
  },
  histories: [
    { firstReceipt: "history", firstSettlement: "refresh" },
    { firstReceipt: "history", firstSettlement: "completion" },
    { firstReceipt: "ack", firstSettlement: "refresh" },
    { firstReceipt: "ack", firstSettlement: "completion" },
  ],
  label: ({ firstReceipt, firstSettlement }: History) => `${firstReceipt} then ${firstSettlement}`,
  model: expectedTrace,
  check: (_history, observed, expected) => differs("reconnect trace", "continuity", observed, expected) ?? pass,
  calibrations: [
    {
      name: "equal-text submissions incorrectly coalesced",
      law: "continuity",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "both receipts" && Array.isArray(entry.value) ? { ...entry, value: entry.value.slice(1) } : entry,
        ),
    },
  ],
  driver: async ({ firstReceipt, firstSettlement }, observe) => {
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
              id: item.id,
              text: item.text,
              turn: item.turnId ?? null,
              client: item.clientId ?? null,
              role: item.role,
              copy: item.role === "user" ? (item.copyText ?? null) : null,
              files: item.referencedFiles ?? [],
              attachments: item.contextAttachments ?? [],
            }
          : { id: item.id, kind: item.kind },
      );
    try {
      sessionActor.send(resumedThreadFixture("thread"));
      const initial = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(initial.promise);
      const loading = host.history.loadLatest();
      const target = { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
      const item = localUserDialogueItemFromInput({ id: "local-user-1", clientId: "send", text: "Repeat", codexInput: [] });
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
      observe("streaming", rows());

      const obsolete = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(obsolete.promise);
      const oldRead = host.history.loadLatest();
      sessionActor.send({ type: "connection.scoped-cleared" });
      observe("disconnected", rows());
      observe("restored", await commands.ensureRestoredThreadLoaded());
      const pending = deferred<ThreadHistoryPage>();
      readHistoryPage.mockReturnValueOnce(pending.promise);
      const refresh = host.history.loadLatest();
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
    } finally {
      sessionActor.stop();
    }
  },
});
