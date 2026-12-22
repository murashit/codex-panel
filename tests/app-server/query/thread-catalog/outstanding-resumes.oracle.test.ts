/**
 * A delayed resume must respect later name, pin and archive decisions for that thread.
 *
 * ```ts
 * catalog.withResumePublication(id, resume) // → a name cleared while waiting stays cleared
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { deferred } from "../../../support/async";
import { panelThreadFixture } from "../../../support/panel-thread";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { definition, type History, ids } from "./outstanding-resumes.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/query/thread-catalog/thread-projection.ts#projectThreadFacts",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.withResumePublication",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.acceptFacts",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.activeThreadsSnapshot",
  ],
  async driver({ second, target, fact, order, duringFirstReply }, observe) {
    function apply(change: History["fact"]) {
      if (change === "archive") catalog.acceptFacts({ type: "thread-archived", threadId: target });
      else if (change === "pin" || change === "unpin")
        catalog.acceptFacts({ type: "thread-pinned", threadId: target, isPinned: change === "pin" });
      else catalog.acceptFacts({ type: "thread-renamed", threadId: target, name: change === "rename" ? "confirmed" : null });
    }
    const { catalog } = threadCatalogFixture(async () => ids.map((id) => threadListRecord({ id, name: "listed" })), {
      onPublishedFacts(facts) {
        if (duringFirstReply && facts.some((f) => f.type === "thread-upserted" && f.thread.id === "a")) apply(fact);
      },
    });
    await catalog.fetchActiveThreads();
    if (fact === "unpin") catalog.acceptFacts({ type: "thread-pinned", threadId: target, isPinned: true });
    function start(id: string) {
      const gate = deferred();
      const done = catalog.withResumePublication(id, async (publish) => {
        await gate.promise;
        return publish(panelThreadFixture({ id, name: "resumed", isPinned: id === target && fact === "unpin" }));
      });
      return async () => {
        gate.resolve();
        const row = await done;
        observe("publication", row ? [row.id, row.name, row.isPinned === true] : null);
      };
    }
    const replies = { "first reply": start("a"), "second reply": start(second) };
    for (const step of order) {
      if (step === "first reply" || step === "second reply") {
        await replies[step]();
      } else {
        apply(step === "fact" ? fact : step);
      }
      const visible = catalog
        .activeThreadsSnapshot()
        ?.map(({ id, name, isPinned }) => [id, name, isPinned === true])
        .sort();
      observe(step, visible);
    }
  },
});
