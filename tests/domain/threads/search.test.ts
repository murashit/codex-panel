import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Thread } from "../../../src/domain/threads/model";
import { resolveThreadSearchQuery, threadSearchMatches } from "../../../src/domain/threads/search";
import { panelThreadFixture } from "../../support/panel-thread";

describe("thread search", () => {
  it("ranks exact, prefix, substring and fuzzy titles independently of inventory order and age", () => {
    const kinds = ["exact", "prefix", "substring", "fuzzy"] as const;
    fc.assert(
      fc.property(
        fc.shuffledSubarray([...kinds], { minLength: kinds.length }),
        fc.tuple(fc.nat(), fc.nat(), fc.nat(), fc.nat()),
        (order, ages) => {
          const names = { exact: "Alpha", prefix: "Alpha plan", substring: "An Alpha plan", fuzzy: "a-l-p-h-a" };
          const threads = order.map((id, index) => thread({ id, name: names[id], updatedAt: ages[index] ?? 0 }));
          expect(threadSearchMatches(threads, "alpha").map((match) => match.thread.id)).toEqual(kinds);
          expect(resolveThreadSearchQuery(threads, "alpha")).toMatchObject({ kind: "match", match: { thread: { id: "exact" } } });
          const partial = threads.filter((thread) => thread.id !== "exact");
          expect(resolveThreadSearchQuery(partial, "alpha")).toMatchObject({ kind: "match", match: { thread: { id: "prefix" } } });
          const ambiguous = [...partial, thread({ id: "newer", name: "Alpha notes", updatedAt: Number.MAX_SAFE_INTEGER })];
          const resolution = resolveThreadSearchQuery(ambiguous, "alpha");
          expect(resolution.kind).toBe("multiple");
          const matches = resolution.kind === "multiple" ? resolution.matches : [];
          expect(matches.map((match) => match.thread.id)).toEqual(["newer", "prefix"]);
        },
      ),
    );
  });

  it("does not match full or short ids", () => {
    const threads = [
      thread({ id: "019abcde-0000-7000-8000-000000000001", name: "Project notes" }),
      thread({ id: "thread-other", name: "019abcde planning" }),
    ];

    expect(threadSearchMatches(threads, "019abcde").map((match) => match.thread.id)).toEqual(["thread-other"]);
    expect(threadSearchMatches(threads, "019abcde-0000-7000-8000-000000000001")).toEqual([]);
  });

  it("uses the preview as the searchable title when no explicit name exists", () => {
    const unnamed = thread({ id: "thread-preview", preview: "Investigate query pagination" });

    expect(threadSearchMatches([unnamed], "pagination")).toMatchObject([
      { thread: { id: "thread-preview" }, title: "Investigate query pagination" },
    ]);
  });

  it("uses recency for empty searches", () => {
    expect(
      threadSearchMatches(
        [
          thread({ id: "updated-newer", updatedAt: 20, recencyAt: 10 }),
          thread({ id: "recent", updatedAt: 10, recencyAt: 30 }),
          thread({ id: "updated-only", updatedAt: 25, recencyAt: null }),
        ],
        "",
      ).map((match) => match.thread.id),
    ).toEqual(["recent", "updated-only", "updated-newer"]);
  });

  it("normalizes padded queries and returns a normalized query when nothing matches", () => {
    const threads = [thread({ id: "alpha", name: "Alpha" })];

    expect(threadSearchMatches(threads, "  ALPHA  ").map((match) => match.thread.id)).toEqual(["alpha"]);
    expect(resolveThreadSearchQuery(threads, "  missing  ")).toEqual({ kind: "none", query: "missing" });
  });

  it.each([
    ["🚀plan", "Pre 🚀plan notes", "🚀 Launch Plan", "nalp🚀"],
    ["𠮷計画", "𠮷計画案", "𠮷野家の計画", "画計𠮷"],
  ])("ranks a contiguous match above a newer fuzzy match (%s)", (query, contiguous, fuzzy, reversedQuery) => {
    const threads = [thread({ id: "contiguous", name: contiguous, updatedAt: 1 }), thread({ id: "fuzzy", name: fuzzy, updatedAt: 100 })];

    expect(threadSearchMatches(threads, query).map((match) => match.thread.id)).toEqual(["contiguous", "fuzzy"]);
    expect(threadSearchMatches(threads, reversedQuery)).toEqual([]);
  });

  it("keeps input order when search score and recency tie", () => {
    const threads = [thread({ id: "first", name: "Alpha" }), thread({ id: "second", name: "Alpha" })];

    expect(threadSearchMatches(threads, "alpha").map((match) => match.thread.id)).toEqual(["first", "second"]);
  });
});

function thread(options: Partial<Thread> & { id: string }): Thread {
  return panelThreadFixture({ preview: options.id, ...options });
}
