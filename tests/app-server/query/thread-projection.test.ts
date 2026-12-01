import { describe, expect, it } from "vitest";
import { projectThreadFacts } from "../../../src/app-server/query/thread-projection";
import type { Thread } from "../../../src/domain/threads/model";
import { panelThreadFixture } from "../../support/panel-thread";

describe("thread projection", () => {
  it("projects an ordered fact batch without mutating its snapshots", () => {
    const active = [thread("source"), thread("other")];
    const archived: Thread[] = [];

    const changes = projectThreadFacts({ active, archived }, [
      { type: "thread-upserted", thread: thread("child") },
      { type: "thread-archived", threadId: "child" },
      { type: "thread-archived", threadId: "source" },
    ]);

    expect(changes).toEqual([
      { kind: "upsert", thread: thread("child") },
      { kind: "remove", list: "active", threadId: "child" },
      { kind: "upsert", thread: thread("child", true) },
      { kind: "remove", list: "active", threadId: "source" },
      { kind: "upsert", thread: thread("source", true) },
    ]);
    expect(active).toEqual([thread("source"), thread("other")]);
    expect(archived).toEqual([]);
  });

  it.each([subagent("child"), { ...thread("temporary"), ephemeral: true }])(
    "keeps $id out of the catalog when a thread is published",
    (hidden) => {
      expect(projectThreadFacts({ active: [], archived: [] }, [{ type: "thread-upserted", thread: hidden }])).toEqual([]);
    },
  );

  it("requests revalidation when a fact needs a record absent from the snapshot", () => {
    expect(projectThreadFacts({ active: null, archived: null }, [{ type: "thread-archived", threadId: "unknown" }])).toEqual([
      { kind: "remove", list: "active", threadId: "unknown" },
      { kind: "revalidate", list: "archived" },
    ]);
  });

  it("requests active revalidation when an unarchived thread is absent", () => {
    expect(projectThreadFacts({ active: [], archived: [] }, [{ type: "thread-unarchived", threadId: "unknown" }])).toEqual([
      { kind: "remove", list: "archived", threadId: "unknown" },
      { kind: "revalidate", list: "active" },
    ]);
  });

  it("projects pinned state into active and archived snapshots", () => {
    expect(
      projectThreadFacts({ active: [thread("thread")], archived: [] }, [{ type: "thread-pinned", threadId: "thread", isPinned: true }]),
    ).toEqual([
      { kind: "pin", list: "active", threadId: "thread", isPinned: true },
      { kind: "pin", list: "archived", threadId: "thread", isPinned: true },
    ]);
  });

  it("moves an existing archived thread into the active list when unarchived", () => {
    expect(
      projectThreadFacts({ active: [], archived: [thread("archived", true)] }, [{ type: "thread-unarchived", threadId: "archived" }]),
    ).toEqual([
      { kind: "remove", list: "archived", threadId: "archived" },
      { kind: "upsert", thread: thread("archived") },
    ]);
  });
});

function thread(id: string, archived = false): Thread {
  return panelThreadFixture({
    id,
    preview: id,
    archived,
  });
}

function subagent(id: string): Thread {
  return {
    ...thread(id),
    provenance: {
      kind: "subagent",
      parentThreadId: "parent",
    },
  };
}
