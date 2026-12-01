import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import { createThreadReferenceResolver } from "../../../../../src/features/chat/app-server/adapters/thread-reference-resolver";
import { panelThreadFixture } from "../../../../support/panel-thread";

import { emptyComposerInputSnapshot } from "../../support/composer-input";

describe("thread reference resolver", () => {
  it("does not request history when the app-server client is unavailable", async () => {
    const resolver = createThreadReferenceResolver({
      currentClient: () => null,
      resolveFileReference: () => null,
    });

    await expect(resolver(threadFixture(), "summarize", emptyComposerInputSnapshot())).rejects.toThrow("not connected");
  });

  it("reports when the referenced thread has no readable turns", async () => {
    const request = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const resolver = createThreadReferenceResolver({ currentClient: () => ({ request }), resolveFileReference: () => null });

    await expect(resolver(threadFixture(), "summarize", emptyComposerInputSnapshot())).rejects.toThrow(
      "Referenced thread has no readable turns.",
    );
    expect(request).toHaveBeenCalledOnce();
  });

  it("reports app-server history failures", async () => {
    const request = vi.fn().mockRejectedValue(new Error("history unavailable"));
    const resolver = createThreadReferenceResolver({ currentClient: () => ({ request }), resolveFileReference: () => null });

    await expect(resolver(threadFixture(), "summarize", emptyComposerInputSnapshot())).rejects.toThrow("history unavailable");
  });
});

function threadFixture(): Thread {
  return panelThreadFixture({
    id: "019abcde-0000-7000-8000-000000000001",
    name: "Other",
  });
}
