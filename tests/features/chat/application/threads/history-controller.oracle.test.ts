/**
 * Stale history cannot displace live answers, notices or a newer cursor. A failed refresh must leave older
 * pages retryable.
 *
 * ```ts
 * history.loadOlder() // → an obsolete reply cannot move the reader's cursor
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import { deferred } from "../../../../support/async";
import { historyPage, sessionStreamItems } from "../../support/thread-stream";
import { completeLiveTurn, type HistoryPageReader, historyFixture, message } from "./history-controller.fixture";
import { definition } from "./history-controller.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/threads/history-controller.ts",
    "src/features/chat/domain/thread-stream/history.ts#reconcileHistory",
  ],
  async driver(history, observe) {
    if ("restoreThenRefresh" in history) {
      const previous = message("previous", "Previous", "prior");
      const middle = message("middle", "Middle", "middle-turn");
      const replaced = message("replaced", "Old paragraph", "middle-turn");
      const restored = deferred<ThreadHistoryPage>();
      const { loader, sessionActor } = historyFixture(
        vi
          .fn<HistoryPageReader>()
          .mockResolvedValueOnce(historyPage({ prior: [previous] }))
          .mockReturnValueOnce(restored.promise)
          .mockResolvedValueOnce(
            historyPage({ prior: [previous], "middle-turn": [middle], running: [message("answer", "Hello", "running")] }),
          ),
      );
      try {
        await loader.loadLatest("thread", "refresh");
        const inFlight = loader.loadLatest("thread", "restore");
        completeLiveTurn(sessionActor);
        restored.resolve(historyPage({ prior: [previous], "middle-turn": [middle, replaced] }));
        await inFlight;
        const reading = () => sessionStreamItems(sessionActor.getSnapshot()).map((item) => ("text" in item ? item.text : null));
        observe("restored older answers before live completion", reading());
        await loader.loadLatest("thread", "refresh");
        observe("refreshed middle answer", reading());
      } finally {
        sessionActor.stop();
      }
      return;
    }
    if ("notice" in history) {
      const previous = message("previous", "Previous answer", "previous-turn");
      const read = vi
        .fn<HistoryPageReader>()
        .mockResolvedValueOnce(historyPage({ "previous-turn": [previous] }))
        .mockResolvedValueOnce(
          historyPage({
            earlier: [message("earlier", "Earlier", "earlier")],
            "previous-turn": [previous],
            running: [message("answer", "Hello", "running")],
          }),
        );
      const { loader, sessionActor } = historyFixture(read);
      try {
        await loader.loadLatest("thread", "refresh");
        const notice = () =>
          sessionActor.send({
            type: "thread-stream.system-item-added",
            item: { id: "notice", kind: "system", role: "system", text: "Session notice" },
          });
        if (history.notice === "before reply") notice();
        completeLiveTurn(sessionActor);
        if (history.notice === "after reply") notice();
        await loader.loadLatest("thread", "restore");
        observe(
          "restored reading order",
          sessionStreamItems(sessionActor.getSnapshot()).map((item) =>
            item.kind === "dialogue" || item.kind === "system" ? item.text : null,
          ),
        );
      } finally {
        sessionActor.stop();
      }
      return;
    }
    if ("failures" in history) {
      const older = deferred<ThreadHistoryPage>();
      const refresh = deferred<ThreadHistoryPage>();
      const read = vi
        .fn<HistoryPageReader>()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(refresh.promise)
        .mockImplementation(async (thread, cursor) =>
          thread === "thread" && cursor === "older" ? historyPage({ earlier: [message("old", "Earlier note", "earlier")] }) : null,
        );
      const { loader, sessionActor, addSystemMessage, showLatestPageAtBottom } = historyFixture(read, { historyCursor: "older" });
      try {
        completeLiveTurn(sessionActor);
        const loads = { older: loader.loadOlder(), refresh: loader.loadLatest("thread", "refresh") };
        const visible = () => ({
          messages: addSystemMessage.mock.calls.map(([text]) => text),
          reading: sessionStreamItems(sessionActor.getSnapshot()).map((item) => ("text" in item ? item.text : null)),
          jumped: showLatestPageAtBottom.mock.calls.length > 0,
        });
        for (const event of history.failures) {
          if (event === "older") older.reject(new Error("Older page failed"));
          else refresh.reject(new Error("Refresh failed"));
          await loads[event];
          observe(event, visible());
        }
        await loader.loadOlder();
        observe("retried older page", visible());
      } finally {
        sessionActor.stop();
      }
      return;
    }
    const { order } = history;
    const first = deferred<ThreadHistoryPage>();
    const latest = deferred<ThreadHistoryPage>();
    const { loader, sessionActor, showLatestPageAtBottom } = historyFixture(
      vi.fn<HistoryPageReader>().mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise),
    );
    const loads = { first: loader.loadLatest("thread", "refresh"), latest: loader.loadLatest("thread", "restore") };

    for (const event of order) {
      const before = showLatestPageAtBottom.mock.calls.length;
      if (event === "live") completeLiveTurn(sessionActor);
      else {
        const reply = event === "first" ? first : latest;
        reply.resolve(historyPage({ "old-turn": [message("page", event)] }, event));
        await loads[event];
      }

      const state = sessionActor.getSnapshot();
      observe(event, {
        latestPageShown: showLatestPageAtBottom.mock.calls.length > 0,
        ...(event !== "live" && { requestedBottom: showLatestPageAtBottom.mock.calls.length > before }),
        cursor: state.context.threadStream.historyCursor,
        loading: state.hasTag("loading-history"),
        rows: sessionStreamItems(state).map((item) => [item.id, "text" in item ? item.text : null]),
      });
    }
  },
});
