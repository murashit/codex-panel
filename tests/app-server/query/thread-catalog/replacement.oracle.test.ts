import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { eventOrders } from "../../../support/event-orders";
import { panelThreadFixture as thread } from "../../../support/panel-thread";
import { threadCatalogFixture } from "../../../support/thread-catalog";
import { expectedHistory } from "./replacement.model";

oracleProperty({
  id: "catalog.replace",
  owns: ["src/app-server/query/thread-catalog/pending-replacement.ts"],
  law: {
    statement: "Each replacement releases its own queued facts; independent publications may finish in either order.",
    authority: "docs/design.md — Which state wins",
    limits: "All six orders of two finishes and one batch renaming both children.",
  },
  histories: eventOrders("finish-a", "finish-b", "rename-both"),
  model: expectedHistory,
  driver({ order: schedule }, observe) {
    const renamed: string[] = [];
    const { catalog } = threadCatalogFixture(async () => [], {
      onPublishedFacts: (facts) => {
        for (const fact of facts) if (fact.type === "thread-renamed") renamed.push(fact.threadId);
      },
    });
    const a = catalog.beginReplacement("source-a");
    const b = catalog.beginReplacement("source-b");
    a.attach(thread({ id: "a" }));
    b.attach(thread({ id: "b" }));
    for (const event of schedule) {
      if (event === "finish-a") a.finish(false);
      else if (event === "finish-b") b.finish(false);
      else catalog.facts.applyBatch(["a", "b"].map((threadId) => ({ type: "thread-renamed", threadId, name: "Renamed" })));

      observe(event, [...renamed].sort());
    }
  },
  check: (_, trace, expected) => differs("published", "replacement", trace, expected) ?? pass,
  calibrations: [
    {
      name: "rename emitted twice",
      law: "replacement",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((item, index) => (index === t.length - 1 ? { ...item, value: ["a", "a", "b"] } : item)),
    },
  ],
});
