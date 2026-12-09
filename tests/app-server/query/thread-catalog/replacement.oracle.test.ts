import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import type { Thread } from "../../../../src/domain/threads/model";
import { panelThreadFixture as thread } from "../../../support/panel-thread";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { definition } from "./replacement.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/query/thread-catalog/pending-replacement.ts",
    "src/app-server/query/thread-catalog/thread-catalog.ts#applyBatch",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.acceptFacts",
    "src/app-server/query/thread-catalog/thread-catalog.ts#threadIdForFact",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.beginReplacement",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.visibleThreadId",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.publishedRows",
  ],
  async driver({ order: schedule }, observe) {
    if (schedule[0] === "rename during publication") {
      const { catalog } = threadCatalogFixture(async () => ["source-a", "source-b"].map((id) => threadListRecord({ id })), {
        onPublishedFacts: (facts) => {
          if (facts.some((fact) => fact.type === "thread-upserted" && fact.thread.id === "a")) {
            for (const id of ["a", "b"]) catalog.facts.apply({ type: "thread-renamed", threadId: id, name: id + " renamed" });
          }
        },
      });
      await catalog.fetchActiveThreads();
      const first = catalog.beginReplacement("source-a");
      const second = catalog.beginReplacement("source-b");
      try {
        first.attach(thread({ id: "a", name: "a" }));
        second.attach(thread({ id: "b", name: "b" }));
        first.finish(true);
      } catch (error) {
        observe("first fork announced", error);
        return;
      }
      const names = () => ["a", "b"].map((id) => catalog.activeThreadsSnapshot()?.find((row) => row.id === id)?.name ?? null);
      observe("first fork announced", names());
      second.finish(false);
      second.finish(true);
      observe("second fork announced", {
        names: names(),
        sourceRetained: catalog.activeThreadsSnapshot()?.some((row) => row.id === "source-b"),
      });
      return;
    }
    if (schedule[0] === "unknown row during refresh") {
      let listed = ["source"];
      const { catalog } = threadCatalogFixture(async () => listed.map((id) => threadListRecord({ id })));
      await catalog.fetchActiveThreads();
      const retry = schedule[1] === "retry archive";
      const publication = catalog.beginReplacement("source", retry ? "retry" : "create");
      listed = ["other", "source"];
      let refresh = "waiting";
      void catalog.refreshActiveThreads().then(
        () => {
          refresh = "ready";
        },
        () => {
          refresh = "failed";
        },
      );
      const ids = () =>
        catalog
          .activeThreadsSnapshot()
          ?.map((row) => row.id)
          .sort();
      await nextTurn();
      observe("before fork outcome", { rows: ids(), refresh });
      publication.finish(retry);
      await nextTurn();
      observe("fork settled", { rows: ids(), refresh });
      return;
    }
    if (schedule[0] === "independent row during fork") {
      let active = ["source"];
      let archived = ["returning"];
      const { catalog } = threadCatalogFixture(async (isArchived) =>
        (isArchived ? archived : active).map((id) => threadListRecord({ id })),
      );
      await Promise.all([catalog.fetchActiveThreads(), catalog.refreshArchivedThreads()]);
      const publication = catalog.beginReplacement("source");
      const restored = schedule[1] === "restored";
      if (restored) active = ["source", "returning"];
      else archived = ["filed", "returning"];
      // The stalled fork has not yet returned its child id. The restored thread already
      // existed, and an unrelated archive entry cannot be this unpublished child.
      const refreshing = restored ? catalog.refreshActiveThreads() : catalog.refreshArchivedThreads();
      await nextTurn();
      observe(
        "while the fork is outstanding",
        (restored ? catalog.activeThreadsSnapshot() : catalog.archivedThreadsSnapshot())?.map(({ id }) => id).sort(),
      );
      publication.finish(false);
      await refreshing;
      return;
    }
    if (schedule[0] === "archive listing precedes publication") {
      let serverArchived = false;
      const { catalog } = threadCatalogFixture(async (archived) =>
        (archived ? (serverArchived ? ["previous", "source"] : ["previous"]) : serverArchived ? ["child"] : ["source"]).map((id) =>
          threadListRecord({ id }),
        ),
      );
      await Promise.all([catalog.fetchActiveThreads(), catalog.refreshArchivedThreads()]);
      const publication = catalog.beginReplacement("source");
      publication.attach(thread({ id: "child" }));
      serverArchived = true;
      // Another list request can already see the server move before the archive command settles in Panel.
      await Promise.all([catalog.refreshActiveThreads(), catalog.refreshArchivedThreads()]);
      const view = () => ({
        active: catalog
          .activeThreadsSnapshot()
          ?.map((row) => row.id)
          .sort(),
        archived: catalog
          .archivedThreadsSnapshot()
          ?.map((row) => row.id)
          .sort(),
      });
      observe("before archive confirmation", view());
      publication.finish(true);
      observe("after archive confirmation", view());
      return;
    }
    if (schedule[0] === "finish after source update") {
      const { catalog } = threadCatalogFixture(async (archived) => (archived ? [] : [threadListRecord({ id: "source" })]));
      await Promise.all([catalog.fetchActiveThreads(), catalog.refreshArchivedThreads()]);
      const replacement = catalog.beginReplacement("source");
      replacement.attach(thread({ id: "child" }));
      if (schedule[1] === "restore") {
        catalog.facts.apply({ type: "thread-archived", threadId: "source" });
        catalog.facts.apply({ type: "thread-unarchived", threadId: "source" });
      } else {
        catalog.facts.apply({ type: "thread-renamed", threadId: "source", name: "Renamed source" });
      }
      replacement.finish(true);
      observe("published lists", {
        active: catalog
          .activeThreadsSnapshot()
          ?.map((row) => row.id)
          .sort(),
        archived: catalog.archivedThreadsSnapshot()?.map(({ id, name }) => ({ id, name })),
      });
      return;
    }
    if (schedule[0] === "refresh") {
      let listed = ["source"];
      const { catalog } = threadCatalogFixture(async () => listed.map((id) => threadListRecord({ id })));
      await catalog.fetchActiveThreads();
      const publication = catalog.beginReplacement("source");
      const visible = () => catalog.activeThreadsSnapshot() ?? [];
      const ids = () =>
        visible()
          .map((row) => row.id)
          .sort();
      // Both the Threads view and the panel toolbar mark an existing row, never a raw ID.
      const selected = (rows: readonly Thread[] = visible()) => {
        const selectedId = catalog.visibleThreadId(rows, "child");
        return rows.find((row) => row.id === selectedId)?.id ?? null;
      };
      listed = ["child"];
      const refresh = catalog.refreshActiveThreads();
      await nextTurn();
      observe("child not identified", ids());
      publication.attach(thread({ id: "child" }));
      await refresh;
      observe("child identified", { visible: ids(), selected: selected() });
      listed = [];
      await catalog.refreshActiveThreads();
      observe("both rows outside refreshed page", ids());
      observe("filtered list without source", selected([thread({ id: "other" })]));
      publication.finish(schedule[1] === "archive");
      observe("publication finished", { visible: ids(), selected: selected() });
      return;
    }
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
