import { describe, expect, it } from "vitest";
import { reconcileTurnSnapshot } from "../../../../../src/features/chat/domain/thread-stream/turn-snapshot";
import { userDialogue } from "./turn-snapshot.fixture";

describe("reconcileTurnSnapshot", () => {
  it("retains notes on a legacy recorded message without attributing them to another ID with identical text", () => {
    const files = [{ name: "Known", path: "Known.md" }];
    const known = userDialogue("old-server-id", "Repeat", "turn");
    const unrelated = userDialogue("other-server-id", "Repeat", "turn");
    const visible = [{ ...known, referencedFiles: files }];
    expect(reconcileTurnSnapshot([unrelated, known], visible)).toMatchObject([
      { id: known.id, referencedFiles: files },
      { id: unrelated.id },
    ]);
    expect(reconcileTurnSnapshot([unrelated, known], visible)[1]).not.toHaveProperty("referencedFiles");
  });
});
