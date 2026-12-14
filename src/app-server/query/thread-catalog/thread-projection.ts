import { applyThreadCatalogChange, type ThreadCatalogChange, threadCatalogChangeList } from "../../../domain/threads/catalog";
import type { ThreadFact } from "../../../domain/threads/facts";
import { isThreadVisibleInCatalog, type Thread } from "../../../domain/threads/model";

interface ThreadLists {
  active: readonly Thread[] | null;
  archived: readonly Thread[] | null;
}

export function projectThreadFacts(snapshots: ThreadLists, facts: readonly ThreadFact[]): ThreadCatalogChange[] {
  const lists = { ...snapshots };
  const changes: ThreadCatalogChange[] = [];
  for (const fact of facts) {
    for (const change of threadListChangesForFact(lists, fact)) {
      const list = threadCatalogChangeList(change);
      lists[list] = applyThreadCatalogChange(lists[list], change);
      changes.push(change);
    }
  }
  return changes;
}

function threadListChangesForFact(snapshots: ThreadLists, fact: ThreadFact): ThreadCatalogChange[] {
  switch (fact.type) {
    case "thread-upserted":
      return isThreadVisibleInCatalog(fact.thread) ? [{ kind: "upsert", thread: { ...fact.thread, archived: false } }] : [];
    case "thread-renamed":
    case "thread-pinned": {
      const change =
        fact.type === "thread-renamed"
          ? ({ kind: "rename", name: fact.name } as const)
          : ({ kind: "pin", isPinned: fact.isPinned } as const);
      return [
        { ...change, list: "active", threadId: fact.threadId },
        { ...change, list: "archived", threadId: fact.threadId },
      ];
    }
    case "thread-archived":
    case "thread-unarchived": {
      const archived = fact.type === "thread-archived";
      const from = archived ? "active" : "archived";
      const [thread, ...others] = snapshots[from]?.filter((row) => row.id === fact.threadId) ?? [];
      const changes: ThreadCatalogChange[] = [{ kind: "remove", list: from, threadId: fact.threadId }];
      if (thread) changes.push({ kind: "upsert", thread: { ...thread, archived } });
      if (!thread || others.some((row) => row.name !== thread.name || !!row.isPinned !== !!thread.isPinned)) {
        changes.push({ kind: "revalidate", list: archived ? "archived" : "active" });
      }
      return changes;
    }
    case "thread-deleted":
      return [
        { kind: "remove", list: "active", threadId: fact.threadId },
        { kind: "remove", list: "archived", threadId: fact.threadId },
      ];
  }
}
