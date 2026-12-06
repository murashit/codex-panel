import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import { deferred } from "../../../../support/async";
import { eventOrders } from "../../../../support/event-orders";
import { historyPage, sessionStreamItems } from "../../support/thread-stream";
import { completeLiveTurn, type HistoryPageReader, historyFixture, message } from "./history-controller.fixture";
import { expectedHistory } from "./history-controller.model";

oracleProperty({
  id: "history.refresh",
  owns: ["src/features/chat/application/threads/history-controller.ts"],
  law: {
    statement: "A stale history page cannot publish its cursor or displace a live completion.",
    authority: "Conversation history and refresh contract",
    limits: "All orders of two replies and one live completion.",
  },
  histories: eventOrders("first", "latest", "live"),
  model: expectedHistory,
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

      observe(event, [sessionActor.getSnapshot().context.threadStream.historyCursor, sessionActor.getSnapshot().hasTag("loading-history")]);
    }
    observe(
      "rows",
      sessionStreamItems(sessionActor.getSnapshot()).map((item) => [item.id, "text" in item ? item.text : null]),
    );
  },
  check: (_, trace, expected) => differs("trace", "history.refresh", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale refresh publishes an old cursor",
      law: "history.refresh",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((e) => (e.checkpoint === "first" ? { ...e, value: ["first", false] } : e)),
    },
  ],
});
