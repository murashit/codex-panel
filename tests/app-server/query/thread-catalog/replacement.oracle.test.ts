import { oracleProperty } from "@tanstack/oracles";
import { panelThreadFixture as thread } from "../../../support/panel-thread";
import { threadCatalogFixture } from "../../../support/thread-catalog";
import { definition } from "./replacement.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/query/thread-catalog/pending-replacement.ts"],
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
});
