import { describe, expect, it } from "vitest";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { reconcileTurnSnapshot } from "../../../../../src/features/chat/domain/thread-stream/turn-snapshot";
import { userDialogue } from "./turn-snapshot.fixture";

describe("reconcileTurnSnapshot", () => {
  it("keeps file context on the corresponding occurrence of repeated input without client IDs", () => {
    const referencedFiles = [{ name: "Note", path: "Note.md" }];
    const first = userDialogue("server-first", "Continue", "turn");
    const second = userDialogue("server-second", "Continue", "turn");

    const items = reconcileTurnSnapshot(
      [first, second],
      [
        { ...userDialogue("local-user-first", "Continue", "turn"), referencedFiles },
        userDialogue("local-steer-second", "Continue", "turn"),
      ],
    );

    expect(items).toEqual([{ ...first, referencedFiles }, second]);
  });

  it.each([false, true])("uses text fallback only for snapshots without client IDs (identified message present: %s)", (identified) => {
    const completedTurnOptimistic = {
      ...userDialogue("local-user-completed", "same text", "completed"),
      contextAttachments: [{ label: "Completed context", detail: "completed" }],
      referencedFiles: [{ name: "Local", path: "Local.md" }],
    } satisfies ThreadStreamItem;
    const server = { ...userDialogue("server-user", "same text", "completed"), referencedFiles: [] };
    const identifiedMessage = userDialogue("server-second", "other text", "completed", "client-id");

    const next = reconcileTurnSnapshot(identified ? [server, identifiedMessage] : [server], [completedTurnOptimistic]);

    expect(next).toEqual(
      identified
        ? [completedTurnOptimistic, server, identifiedMessage]
        : [{ ...server, contextAttachments: completedTurnOptimistic.contextAttachments }],
    );
  });
});
