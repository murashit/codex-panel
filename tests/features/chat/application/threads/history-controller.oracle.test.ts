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
  owns: ["src/features/chat/application/threads/history-controller.ts"],
  async driver(history, observe) {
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
        const loads = { older: loader.loadOlder(), refresh: loader.loadLatest() };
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
    const loads = { first: loader.loadLatest(), latest: loader.loadLatest("thread", "restore") };

    for (const event of order) {
      if (event === "live") completeLiveTurn(sessionActor);
      else {
        const reply = event === "first" ? first : latest;
        reply.resolve(historyPage({ "old-turn": [message("page", event)] }, event));
        await loads[event];
      }

      const state = sessionActor.getSnapshot();
      observe(event, {
        latestPageShown: showLatestPageAtBottom.mock.calls.length > 0,
        cursor: state.context.threadStream.historyCursor,
        loading: state.hasTag("loading-history"),
        rows: sessionStreamItems(state).map((item) => [item.id, "text" in item ? item.text : null]),
      });
    }
  },
});
