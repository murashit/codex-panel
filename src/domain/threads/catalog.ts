import { isThreadVisibleInCatalog, type Thread } from "./model";

export interface ThreadReplacementPublication {
  readonly attach: (replacement: Thread) => void;
  finish(sourceArchived: boolean): void;
}

export type BeginThreadReplacement = (sourceThreadId: string, mode: "create" | "retry") => ThreadReplacementPublication;

type ThreadCatalogList = "active" | "archived";

export type ThreadCatalogChange =
  | { readonly kind: "upsert"; readonly thread: Thread }
  | { readonly kind: "remove"; readonly list: ThreadCatalogList; readonly threadId: string }
  | { readonly kind: "rename"; readonly list: ThreadCatalogList; readonly threadId: string; readonly name: string | null }
  | { readonly kind: "pin"; readonly list: ThreadCatalogList; readonly threadId: string; readonly isPinned: boolean }
  | { readonly kind: "revalidate"; readonly list: ThreadCatalogList };

export function threadCatalogChangeList(change: ThreadCatalogChange): ThreadCatalogList {
  return change.kind === "upsert" ? (change.thread.archived ? "archived" : "active") : change.list;
}

export function applyThreadCatalogChange(snapshot: readonly Thread[] | null, change: ThreadCatalogChange): readonly Thread[] | null {
  if (!snapshot) return null;
  switch (change.kind) {
    case "revalidate":
      return snapshot;
    case "upsert": {
      if (!isThreadVisibleInCatalog(change.thread)) return snapshot;
      const existing = snapshot.filter((thread) => thread.id === change.thread.id);
      if (existing.length === 0) return [change.thread, ...snapshot];
      if (existing.every((thread) => threadCatalogEntryEqual(thread, change.thread))) return snapshot;
      return snapshot.map((thread) => (thread.id === change.thread.id ? change.thread : thread));
    }
    case "remove": {
      if (!snapshot.some((thread) => thread.id === change.threadId)) return snapshot;
      return snapshot.filter((thread) => thread.id !== change.threadId);
    }
    case "rename": {
      if (!snapshot.some((thread) => thread.id === change.threadId && thread.name !== change.name)) return snapshot;
      return snapshot.map((thread) => (thread.id === change.threadId ? { ...thread, name: change.name } : thread));
    }
    case "pin": {
      if (!snapshot.some((thread) => thread.id === change.threadId && (thread.isPinned === true) !== change.isPinned)) return snapshot;
      return snapshot.map((thread) => (thread.id === change.threadId ? { ...thread, isPinned: change.isPinned } : thread));
    }
  }
}

function threadCatalogEntryEqual(left: Thread, right: Thread): boolean {
  return (
    left.id === right.id &&
    left.preview === right.preview &&
    left.name === right.name &&
    left.archived === right.archived &&
    (left.isPinned === true) === (right.isPinned === true) &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.recencyAt === right.recencyAt &&
    JSON.stringify(left.provenance) === JSON.stringify(right.provenance)
  );
}
