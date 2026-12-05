import { describe, expect, it } from "vitest";
import {
  initialChatThreadStreamState,
  reduceThreadStreamSlice,
  threadStreamActiveState,
  threadStreamItems,
  threadStreamRollbackCandidate,
} from "../../../../../src/features/chat/application/state/thread-stream";
import type { ThreadStreamItem, UserThreadStreamDialogueItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { assistantDelta } from "../../support/thread-stream";
import { transcriptFromItems } from "../../support/transcript";

describe("thread stream state", () => {
  it("appends assistant deltas after stable history", () => {
    const history = dialogueItem("history");
    const running = activeView("turn", [], [history]);
    const next = reduceThreadStreamSlice(running, assistantDelta({ itemId: "assistant", turnId: "turn", delta: "hello" }));

    expect(threadStreamItems(next)).toEqual([history, expect.objectContaining({ id: "assistant", text: "hello", turnId: "turn" })]);
  });

  it("keeps pending steers outside canonical stream items until the server observes them", () => {
    let state = activeView("turn", [dialogueItem("prompt")]);
    const pending = userDialogueFixture("local-steer", "follow up", {
      clientId: "local-steer",
      turnId: "turn",
      referencedFiles: [{ name: "Note", path: "Note.md" }],
      contextAttachments: [{ label: "Pending context" }],
    }) satisfies Extract<ThreadStreamItem, { dialogueKind: "user" }>;
    state = reduceThreadStreamSlice(state, { type: "thread-stream.pending-steer-added", item: pending });
    state = reduceThreadStreamSlice(state, assistantDelta({ itemId: "assistant", turnId: "turn", delta: "working" }));

    expect(threadStreamItems(state).map((item) => item.id)).toEqual(["prompt", "assistant"]);
    expect(state.pendingSteers).toEqual([pending]);

    const committed = reduceThreadStreamSlice(state, {
      type: "thread-stream.user-message-observed",
      item: userDialogueFixture("server-steer", "follow up", { clientId: "local-steer", turnId: "turn", contextAttachments: [] }),
    });

    expect(committed.pendingSteers).toEqual([]);
    expect(threadStreamItems(committed)).toEqual([
      expect.objectContaining({ id: "prompt" }),
      expect.objectContaining({ id: "assistant" }),
      expect.objectContaining({
        id: "server-steer",
        clientId: "local-steer",
        referencedFiles: pending.referencedFiles,
        contextAttachments: [],
      }),
    ]);
  });

  it.each([false, true])("replaces an optimistic prompt in place (stable: %s) and keeps server fields authoritative", (stable) => {
    const local = userDialogue("local-user-1", {
      clientId: "client",
      text: "local display",
      copyText: "local raw",
      referencedFiles: [{ name: "Note", path: "Note.md" }],
      contextAttachments: [{ label: "Local context" }],
      provenance: { source: "localUser", channel: "optimistic", interaction: "prompt" },
    });
    const tool = { id: "tool", kind: "tool", role: "tool", text: "working", turnId: "turn" } as const;
    let state = stable ? activeView("turn", [tool], [local]) : activeView(null, [local, tool]);
    const server = userDialogue("server", {
      sourceItemId: "server",
      clientId: "client",
      text: "canonical",
      turnId: "turn",
      contextAttachments: [],
    });
    state = reduceThreadStreamSlice(state, { type: "thread-stream.user-message-observed", item: server });
    expect(threadStreamItems(state)).toEqual([{ ...server, referencedFiles: local.referencedFiles }, tool]);
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.user-message-observed",
      item: { ...server, text: "final" },
    });
    expect(threadStreamItems(state)).toEqual([{ ...server, text: "final", referencedFiles: local.referencedFiles }, tool]);
  });

  it("reconciles a delayed user echo with an existing history turn without losing other entries", () => {
    const earlier = userDialogue("earlier", { turnId: "previous" });
    const existing = assistantDialogueFixture("reply", "Answer", { turnId: "turn" });
    const local = userDialogue("local-user-1", { clientId: "client" });
    const notice = { id: "notice", kind: "system", role: "system", text: "Connected" } as const;
    const state = activeView(null, [], [earlier, existing, notice, local]);
    const server = userDialogue("server", { turnId: "turn", clientId: "client" });
    const next = reduceThreadStreamSlice(state, { type: "thread-stream.user-message-observed", item: server });

    expect(next.history.turns).toEqual([
      { id: "previous", items: [earlier] },
      { id: "turn", items: [existing, server] },
    ]);
    expect(threadStreamItems(next)).toEqual([earlier, existing, server, notice]);
  });

  it.each([
    { match: "text alone", text: "same", sourceItemId: "other", localTurnId: "turn", clientId: "" },
    { match: "source identity alone", text: "different", sourceItemId: "shared", localTurnId: "turn", clientId: "" },
    { match: "a client id from another turn", text: "different", sourceItemId: "other", localTurnId: "other-turn", clientId: "client" },
  ])("does not reconcile by $match", ({ text, sourceItemId, localTurnId, clientId }) => {
    const local = userDialogue("local-user-1", {
      clientId: "client",
      sourceItemId: "shared",
      text: "same",
      turnId: localTurnId,
    });
    const state = activeView("turn", [], [local]);
    const next = reduceThreadStreamSlice(state, {
      type: "thread-stream.user-message-observed",
      item: userDialogue("external", { text, sourceItemId, turnId: "turn", clientId }),
    });
    expect(threadStreamItems(next).map((item) => item.id)).toEqual(["local-user-1", "external"]);
  });

  it("does not carry pending steers into a different active turn", () => {
    let state = activeView("turn-old", []);
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.pending-steer-added",
      item: userDialogueFixture("local-steer", "follow up", { clientId: "local-steer", turnId: "turn-old" }),
    });

    const next = threadStreamActiveState("turn-new", [], state.pendingSteers);

    expect(next.pendingSteers).toEqual([]);
  });

  it("commits one pending steer without disturbing the remaining FIFO order", () => {
    let state = activeView("turn", []);
    for (const clientId of ["first", "second", "third"]) {
      state = reduceThreadStreamSlice(state, {
        type: "thread-stream.pending-steer-added",
        item: userDialogueFixture(clientId, clientId, { clientId, turnId: "turn" }),
      });
    }

    const next = reduceThreadStreamSlice(state, {
      type: "thread-stream.user-message-observed",
      item: userDialogueFixture("server-second", "second", { clientId: "second", turnId: "turn" }),
    });

    expect(next.pendingSteers.map((item) => item.clientId)).toEqual(["first", "third"]);
    expect(threadStreamItems(next).map((item) => item.id)).toEqual(["server-second"]);
  });

  it("updates repeated output by source item id without exposing the private index", () => {
    let state = activeView("turn", []);
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.item-output-appended",
      itemId: "cmd",
      turnId: "turn",
      delta: "one",
      kind: "command",
      fallbackText: "Command running",
    });
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.item-output-appended",
      itemId: "cmd",
      turnId: "turn",
      delta: "two",
      kind: "command",
      fallbackText: "Command running",
    });

    expect(threadStreamItems(state)).toEqual([expect.objectContaining({ id: "cmd", output: "onetwo" })]);
  });

  it("keeps v2 activity correlation separate from a dynamic tool with the same protocol id", () => {
    let state = activeView("turn", []);
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.item-upserted",
      item: {
        id: "subagent-activity:spawn-call",
        sourceItemId: "subagent-activity:spawn-call",
        kind: "agent",
        role: "tool",
        turnId: "turn",
        action: "spawn",
        coordinationUpdate: "started",
        status: "started",
        senderThreadId: null,
        targets: [{ threadId: "child-thread", label: "/root/scout" }],
        prompt: null,
        model: null,
        reasoningEffort: null,
        agents: [],
      },
    });
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.tool-output-appended",
      itemId: "spawn-call",
      turnId: "turn",
      delta: "spawned",
      fallbackLabel: "spawn_agent",
    });

    expect(threadStreamItems(state)).toEqual([
      expect.objectContaining({ id: "subagent-activity:spawn-call", kind: "agent" }),
      expect.objectContaining({ id: "spawn-call", kind: "tool", output: "spawned" }),
    ]);
  });

  it("appends text only when an existing source item has the same kind", () => {
    let state = activeView("turn", []);
    state = reduceThreadStreamSlice(state, {
      type: "thread-stream.item-text-appended",
      itemId: "shared-source",
      turnId: "turn",
      label: "Tool",
      delta: "tool text",
      kind: "tool",
    });
    const mismatched = reduceThreadStreamSlice(state, {
      type: "thread-stream.item-text-appended",
      itemId: "shared-source",
      turnId: "turn",
      label: "Reasoning",
      delta: "reasoning text",
      kind: "reasoning",
    });
    const matching = reduceThreadStreamSlice(state, {
      type: "thread-stream.item-text-appended",
      itemId: "shared-source",
      turnId: "turn",
      label: "Tool",
      delta: " more",
      kind: "tool",
    });

    expect(threadStreamItems(mismatched)).toEqual([expect.objectContaining({ kind: "tool", text: "Tool: tool text" })]);
    expect(threadStreamItems(matching)).toEqual([expect.objectContaining({ kind: "tool", text: "Tool: tool text more" })]);
  });
});

describe("thread stream selectors", () => {
  it("restores the latest turn's original prompt and raw text after a steer and response", () => {
    const state = initialChatThreadStreamState(
      transcriptFromItems([
        userDialogueFixture("previous", "Earlier prompt", { turnId: "prior" }),
        userDialogueFixture("prompt", "Use `$tool`.", { turnId: "latest", copyText: "Use $tool." }),
        userDialogueFixture("steer", "Wait", { turnId: "latest", clientId: "local-steer-1" }),
        assistantDialogueFixture("answer", "Done", { turnId: "latest" }),
      ]),
    );

    expect(threadStreamRollbackCandidate(state)).toEqual({ turnId: "latest", itemId: "prompt", text: "Use $tool." });
  });

  it("returns null when rollback has no user dialogue candidate", () => {
    const onlyAssistant = initialChatThreadStreamState(
      transcriptFromItems([assistantDialogueFixture("response", "Done", { turnId: "latest" })]),
    );
    expect(threadStreamRollbackCandidate(onlyAssistant)).toBeNull();
    expect(threadStreamRollbackCandidate(initialChatThreadStreamState(transcriptFromItems([])))).toBeNull();
  });
});

function dialogueItem(id: string): ThreadStreamItem {
  return assistantDialogueFixture(id, id);
}

function userDialogue(id: string, fields: Partial<UserThreadStreamDialogueItem> = {}): UserThreadStreamDialogueItem {
  return userDialogueFixture(id, "same", { ...fields });
}

function activeView(
  turnId: string | null,
  items: readonly ThreadStreamItem[],
  stableItems: readonly ThreadStreamItem[] = [],
): ReturnType<typeof initialChatThreadStreamState> {
  return { ...initialChatThreadStreamState(transcriptFromItems(stableItems)), ...threadStreamActiveState(turnId, items) };
}
