import { describe, expect, it } from "vitest";
import { initialChatThreadStreamState, threadStreamActiveState } from "../../../../../src/features/chat/application/state/thread-stream";
import { captureForkDisplaySnapshot } from "../../../../../src/features/chat/application/threads/fork-display-snapshot";
import { taskProgressFixture as taskProgress } from "../../support/thread-stream";
import { transcriptFromItems } from "../../support/transcript";

describe("fork display snapshots", () => {
  it.each([
    { kind: "through-turn", turnId: "turn-1", items: ["u1", "plan-progress-turn-1"], cursor: "older" },
    { kind: "before-turn", turnId: "turn-2", items: ["u1", "plan-progress-turn-1"], cursor: "older" },
    { kind: "before-turn", turnId: "turn-1", items: [], cursor: "older" },
    { kind: "before-turn", turnId: "unloaded", items: [], cursor: null },
  ] as const)("captures scoped items and paging cursor $kind $turnId", ({ kind, turnId, items, cursor }) => {
    const stable = initialChatThreadStreamState(
      transcriptFromItems([
        taskProgress("turn-1", { id: "u1" }),
        { id: "system", kind: "system", role: "system", text: "Do not inherit" },
        taskProgress("turn-1"),
        taskProgress("turn-2", { id: "u2" }),
      ]),
    );
    const state = {
      ...stable,
      historyCursor: "older",
      ...threadStreamActiveState("turn-active", [taskProgress("turn-active")]),
    };

    const snapshot = captureForkDisplaySnapshot(state, { kind, turnId });

    expect(snapshot.history.items.map((item) => item.id)).toEqual(items);
    expect(snapshot.historyCursor).toBe(cursor);
  });
});
