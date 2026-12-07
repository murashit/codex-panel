import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import { deferred } from "../../../../support/async";
import { historyPage, sessionStreamItems } from "../../support/thread-stream";
import { completeLiveTurn, type HistoryPageReader, historyFixture, message } from "./history-controller.fixture";
import { definition } from "./history-controller.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/threads/history-controller.ts"],
  async driver(history, observe) {
    const { order } = history;
    const first = deferred<ThreadHistoryPage>();
    const latest = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(
      vi.fn<HistoryPageReader>().mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise),
    );
    const loads = { first: loader.loadLatest(), latest: loader.loadLatest() };

    for (const event of order) {
      if (event === "live") completeLiveTurn(sessionActor);
      else {
        const reply = event === "first" ? first : latest;
        reply.resolve(historyPage({ "old-turn": [message("page", event)] }, event));
        await loads[event];
      }

      const state = sessionActor.getSnapshot();
      observe(event, {
        cursor: state.context.threadStream.historyCursor,
        loading: state.hasTag("loading-history"),
        rows: sessionStreamItems(state).map((item) => [item.id, "text" in item ? item.text : null]),
      });
    }
  },
});
