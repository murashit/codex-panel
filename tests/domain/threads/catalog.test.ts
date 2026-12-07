import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { applyThreadCatalogChange } from "../../../src/domain/threads/catalog";
import type { Thread } from "../../../src/domain/threads/model";
import { panelThreadFixture } from "../../support/panel-thread";

describe("thread catalog read model", () => {
  it("publishes a changed preview without requiring a name or timestamp change", () => {
    const previous = thread("first");
    const unrelated = thread("second");
    const next = { ...previous, preview: "New preview" };

    expect(applyThreadCatalogChange([previous, unrelated], { kind: "upsert", thread: next })).toEqual([next, unrelated]);
  });

  it("upserts one thread without reordering or replacing unrelated entries", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 12 }),
        fc.integer({ min: 0, max: 20 }),
        fc.string({ maxLength: 20 }),
        (ids, targetId, name) => {
          const snapshot = Object.freeze(ids.map((id) => Object.freeze(thread(String(id)))));
          const next = { ...thread(String(targetId)), name };
          const result = applyThreadCatalogChange(snapshot, { kind: "upsert", thread: next });
          if (!result) throw new Error("Expected an updated thread catalog");

          const index = ids.indexOf(targetId);
          expect(result.map((item) => item.id)).toEqual(index < 0 ? [String(targetId), ...ids.map(String)] : ids.map(String));
          for (const original of snapshot.filter((item) => item.id !== String(targetId))) {
            expect(result.find((item) => item.id === original.id)).toEqual(original);
          }
          expect(result.find((item) => item.id === String(targetId))).toEqual(next);
          expect(applyThreadCatalogChange(result, { kind: "upsert", thread: { ...next } })).toBe(result);
        },
      ),
    );
  });

  it("removes only the requested thread and preserves no-op snapshots", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 12 }), fc.integer({ min: 0, max: 20 }), (ids, targetId) => {
        const snapshot = ids.map((id) => thread(String(id)));
        const result = applyThreadCatalogChange(snapshot, { kind: "remove", list: "active", threadId: String(targetId) });
        expect(result?.map((item) => item.id)).toEqual(ids.filter((id) => id !== targetId).map(String));
        expect(result === snapshot, "Removing an absent thread preserves the catalog snapshot identity").toBe(!ids.includes(targetId));
        for (const original of snapshot.filter((item) => item.id !== String(targetId))) {
          expect(result?.find((item) => item.id === original.id)).toEqual(original);
        }
      }),
    );
  });

  it("preserves unchanged names and treats an absent pin as unpinned", () => {
    const snapshot = [thread("first"), thread("second")];

    expect(applyThreadCatalogChange(snapshot, { kind: "rename", list: "active", threadId: "missing", name: "new" })).toBe(snapshot);
    expect(applyThreadCatalogChange(snapshot, { kind: "rename", list: "active", threadId: "first", name: "first" })).toBe(snapshot);
    expect(applyThreadCatalogChange(snapshot, { kind: "pin", list: "active", threadId: "first", isPinned: false })).toBe(snapshot);
    expect(applyThreadCatalogChange(snapshot, { kind: "pin", list: "active", threadId: "first", isPinned: true })).toEqual([
      { ...snapshot[0], isPinned: true },
      snapshot[1],
    ]);
  });

  it("leaves an unloaded catalog unloaded and keeps the current snapshot on revalidation", () => {
    const snapshot = [thread("first")];

    expect(applyThreadCatalogChange(null, { kind: "upsert", thread: thread("first") })).toBeNull();
    expect(applyThreadCatalogChange(snapshot, { kind: "revalidate", list: "active" })).toBe(snapshot);
  });

  it("publishes an interactive thread when its cached provenance changes", () => {
    const current = thread("thread");
    const previous: Thread = { ...current, provenance: { kind: "subagent", parentThreadId: null } };
    expect(applyThreadCatalogChange([previous], { kind: "upsert", thread: current })).toEqual([current]);
  });
});

function thread(id: string): Thread {
  return panelThreadFixture({
    id,
    preview: `Preview ${id}`,
    name: id,
    recencyAt: 1,
  });
}
