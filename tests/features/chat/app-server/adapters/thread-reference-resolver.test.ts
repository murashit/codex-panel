import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../../../src/app-server/connection/client";
import type { Thread } from "../../../../../src/domain/threads/model";
import { createThreadReferenceResolver } from "../../../../../src/features/chat/app-server/adapters/thread-reference-resolver";
import { createChatAppServerGateway } from "../../../../../src/features/chat/app-server/session-gateway";
import {
  appServerAgentMessageFixture as assistant,
  appServerCompletedTurnFixture as turn,
  appServerUserMessageFixture as user,
} from "../../../../support/app-server-records";
import { panelThreadFixture } from "../../../../support/panel-thread";

import { emptyComposerInputSnapshot } from "../../support/composer-input";

describe("thread reference resolver", () => {
  it("reads referenced history and prepares one bundled input", async () => {
    const request = vi.fn().mockResolvedValue({
      data: [
        turn([
          user("u1", "Original request"),
          assistant("a1", "Intermediate response", { phase: "commentary" }),
          user("u2", "Additional requirement"),
          assistant("a2", "Response"),
        ]),
      ],
      nextCursor: "older-turns",
    });
    const client = { request } as unknown as AppServerClient;
    const inputSnapshot = emptyComposerInputSnapshot();
    const resolveFileReference = (target: string) => (target === "Alpha" ? { name: "Alpha", path: "notes/Alpha.md" } : null);
    const resolver = createChatAppServerGateway({
      currentClient: () => client,
      vaultPath: "/vault",
      recordThreadSubscription: vi.fn(),
    }).threadReferences({
      resolveFileReference,
    });

    const result = await resolver(threadFixture(), "summarize [[Alpha]]", inputSnapshot);

    expect(request).toHaveBeenCalledWith("thread/turns/list", {
      threadId: "019abcde-0000-7000-8000-000000000001",
      cursor: null,
      limit: 20,
      sortDirection: "desc",
      itemsView: "full",
    });
    expect(result?.input[0]).toEqual({
      type: "text",
      text: "[Other](codex://threads/019abcde-0000-7000-8000-000000000001)\n\nsummarize [[Alpha]]",
    });
    expect(result?.input[1]).toMatchObject({
      type: "additionalContext",
      key: "codex_panel_referenced_thread",
      kind: "untrusted",
    });
    const reference = result.input[1];
    if (reference?.type !== "additionalContext") throw new Error("Expected referenced thread context");
    let previousPosition = -1;
    for (const text of ["Original request", "Intermediate response", "Additional requirement", "Response"]) {
      const position = reference.value.indexOf(text);
      expect(position).toBeGreaterThan(previousPosition);
      previousPosition = position;
    }
    expect(reference.value).toContain("Earlier turns not fetched: yes");
    expect(result?.input.slice(2)).toEqual([
      { type: "fileReference", name: "Alpha", path: "notes/Alpha.md" },
      {
        type: "additionalContext",
        key: "codex_panel_obsidian_context",
        kind: "untrusted",
        value: "Obsidian references for the current user input:\n- [[Alpha]] -> notes/Alpha.md",
      },
    ]);
    expect(result?.text).toBe("[Other](codex://threads/019abcde-0000-7000-8000-000000000001)\n\nsummarize [[Alpha]]");
  });

  it("does not request history when the app-server client is unavailable", async () => {
    const resolver = createThreadReferenceResolver({
      currentClient: () => null,
      resolveFileReference: () => null,
    });

    await expect(resolver(threadFixture(), "summarize", emptyComposerInputSnapshot())).rejects.toThrow("not connected");
  });

  it("reports when the referenced thread has no readable turns", async () => {
    const request = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const resolver = resolverWithRequest(request);

    await expect(resolver(threadFixture(), "summarize", emptyComposerInputSnapshot())).rejects.toThrow(
      "Referenced thread has no readable turns.",
    );
    expect(request).toHaveBeenCalledOnce();
  });

  it("reports app-server history failures", async () => {
    const request = vi.fn().mockRejectedValue(new Error("history unavailable"));
    const resolver = resolverWithRequest(request);

    await expect(resolver(threadFixture(), "summarize", emptyComposerInputSnapshot())).rejects.toThrow("history unavailable");
  });
});

function threadFixture(): Thread {
  return panelThreadFixture({
    id: "019abcde-0000-7000-8000-000000000001",
    name: "Other",
  });
}

function resolverWithRequest(request: AppServerClient["request"]) {
  const client = { request } as unknown as AppServerClient;
  return createThreadReferenceResolver({ currentClient: () => client, resolveFileReference: () => null });
}
