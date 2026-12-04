import { setImmediate as nextTask } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import { HistoryController, type ThreadHistorySource } from "../../../../../src/features/chat/application/threads/history-controller";
import { projectTurnRuntimeFact } from "../../../../../src/features/chat/application/turns/runtime-fact-projection";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { deferred, eventOrders } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { sessionFixture } from "../../support/state";
import { assistantDelta, historyPage, sessionStreamItems, taskProgressFixture as taskProgress } from "../../support/thread-stream";

describe("HistoryController", () => {
  it.each(["loadLatest", "loadOlder"] as const)("keeps a completed live turn when %s returns an older snapshot", async (method) => {
    const pending = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(() => pending.promise, { historyCursor: "cursor" });
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "running" });
    sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: "Hello" }));
    const loading = loader[method]();
    sessionActor.send({
      type: "turn.completed",
      turnId: "running",
      outcome: "completed",
      turnItems: [],
    });

    pending.resolve(historyPage({ "older-turn": [message("older", "Earlier")], running: [message("answer", "Stale")] }));
    await loading;

    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      expect.objectContaining({ id: "older" }),
      expect.objectContaining({ id: "answer", text: "Hello" }),
    ]);
  });

  it("settles an in-flight read when the panel actor stops", async () => {
    const pending = deferred<ThreadHistoryPage>();
    const { loader, sessionActor, showLatestPageAtBottom } = historyFixture(() => pending.promise);
    const loading = loader.loadLatest();
    expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(true);
    sessionActor.stop();
    await loading;
    pending.resolve(historyPage({}));
    await nextTask();
    expect(showLatestPageAtBottom).not.toHaveBeenCalled();
  });

  it("replaces old history but keeps a turn completed after the latest read started", async () => {
    const pending = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(() => pending.promise, {
      stableItems: [message("old", "Old history", "old-turn")],
    });
    const loading = loader.loadLatest();
    completeLiveTurn(sessionActor);

    pending.resolve(historyPage({}));
    await loading;

    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([expect.objectContaining({ id: "answer", text: "Hello" })]);
    expect(sessionActor.getSnapshot().context.threadStream.hasPriorTurns).toBe(true);
    await loader.loadLatest();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
  });

  it.each(eventOrders("first", "latest", "live"))("keeps the latest page and live completion for $order", async ({ order }) => {
    const first = deferred<ThreadHistoryPage>();
    const latest = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(
      vi.fn<HistoryPageReader>().mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise),
    );
    const loads = { first: loader.loadLatest(), latest: loader.loadLatest() };
    let published = false;
    for (const event of order) {
      if (event === "live") completeLiveTurn(sessionActor);
      else {
        const reply = event === "first" ? first : latest;
        reply.resolve(historyPage({ "old-turn": [message("page", event)] }, event));
        await loads[event];
        published ||= event === "latest";
      }
      expect(sessionActor.getSnapshot().context.threadStream.historyCursor).toBe(published ? "latest" : null);
      expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(!published);
    }
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      expect.objectContaining({ id: "page", text: "latest" }),
      expect.objectContaining({ id: "answer", text: "Hello" }),
    ]);
  });

  it.each(["disposal", "navigation away and back"])("ignores a pending history page after %s", async (change) => {
    const pending = deferred<ThreadHistoryPage | null>();
    const { loader, sessionActor, addSystemMessage } = historyFixture(() => pending.promise);

    const loading = loader.loadLatest();
    expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(true);

    if (change === "disposal") sessionActor.send({ type: "panel.disposed" });
    else {
      for (const id of ["other", "thread"]) {
        sessionActor.send(resumedThreadFixture(panelThreadFixture({ id })));
      }
    }
    pending.resolve(historyPage({ turn: [message("assistant", "Stale")] }, "stale-cursor"));
    await loading;

    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionActor.getSnapshot().context.threadStream.historyCursor).toBeNull();
    expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(false);
    expect(addSystemMessage).not.toHaveBeenCalled();
  });

  it("reports only the newer refresh failure and lets the user retry pagination", async () => {
    const stale = deferred<ThreadHistoryPage | null>();
    const current = deferred<ThreadHistoryPage | null>();
    const readHistoryPage = vi
      .fn<HistoryPageReader>()
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(current.promise)
      .mockResolvedValueOnce(historyPage({ turn: [message("recovered", "Recovered")] }));
    const { loader, sessionActor, addSystemMessage } = historyFixture(readHistoryPage, { historyCursor: "older" });

    const staleLoad = loader.loadOlder();
    const duplicate = loader.loadOlder();
    expect(readHistoryPage).toHaveBeenCalledOnce();
    await duplicate;
    const currentLoad = loader.loadLatest();
    stale.reject(new Error("Stale failure"));
    await staleLoad;

    expect(addSystemMessage).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(true);

    current.reject(new Error("History unavailable"));
    await currentLoad;

    expect(addSystemMessage).toHaveBeenCalledExactlyOnceWith("History unavailable");
    expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(false);
    expect(sessionActor.getSnapshot().context.threadStream.historyCursor).toBe("older");

    await loader.loadOlder();
    expect(readHistoryPage).toHaveBeenLastCalledWith("thread", "older", 20);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([expect.objectContaining({ id: "recovered", text: "Recovered" })]);
  });

  it("loads only older source pages for a draft and never reloads the source latest page", async () => {
    const readHistoryPage = vi.fn<HistoryPageReader>().mockResolvedValue(historyPage({ "older-turn": [message("older", "Older")] }));
    const { loader, sessionActor } = historyFixture(readHistoryPage);
    applyForkDraft(sessionActor, "boundary");

    await loader.loadLatest();
    await loader.loadLatest("source");
    expect(readHistoryPage).not.toHaveBeenCalled();
    await loader.loadOlder();

    expect(sessionStreamItems(sessionActor.getSnapshot()).map((item) => item.id)).toEqual(["older", "boundary"]);
    expect(sessionActor.getSnapshot().context.threadStream.historyCursor).toBeNull();

    await loader.loadOlder();
    await loader.loadLatest();
    expect(readHistoryPage).toHaveBeenCalledExactlyOnceWith("source", "source-older", 20);
  });

  it.each(["resolve", "reject"] as const)(
    "ignores an older page that %s after switching draft boundaries on the same source",
    async (outcome) => {
      const pending = deferred<ThreadHistoryPage>();
      const readHistoryPage = vi.fn<HistoryPageReader>().mockReturnValue(pending.promise);
      const { loader, sessionActor, addSystemMessage } = historyFixture(readHistoryPage);
      applyForkDraft(sessionActor, "boundary");
      const loading = loader.loadOlder();
      applyForkDraft(sessionActor, "other-boundary");

      if (outcome === "resolve") pending.resolve(historyPage({ turn: [message("stale", "Stale")] }, "stale-cursor"));
      else pending.reject(new Error("Stale error"));
      await loading;

      expect(sessionStreamItems(sessionActor.getSnapshot()).map((item) => item.id)).toEqual(["other-boundary"]);
      expect(sessionActor.getSnapshot().context.threadStream.historyCursor).toBe("source-older");
      expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(false);
      expect(addSystemMessage).not.toHaveBeenCalled();
    },
  );

  it("pages older history in place and hydrates overlapping turns with their local context", async () => {
    const inheritedUser = userMessage("local-older", "Inherited older", "older-turn", "older-submission", true);
    const canonicalUser = userMessage("server-older", "Canonical older", "older-turn", "older-submission");
    const earlier = message("earlier", "Earlier answer", "earliest-turn");
    const readHistoryPage = vi
      .fn<HistoryPageReader>()
      .mockResolvedValue(historyPage({ "earliest-turn": [earlier], "older-turn": [canonicalUser] }, "next"));
    const progress = taskProgress("older-turn");
    const { loader, sessionActor, showLatestPageAtBottom } = historyFixture(readHistoryPage, {
      stableItems: [inheritedUser, progress, message("current", "Current", "current-turn")],
      historyCursor: "cursor",
    });

    await loader.loadOlder();

    expect(readHistoryPage).toHaveBeenCalledWith("thread", "cursor", 20);
    expect(sessionActor.getSnapshot().context.threadStream.historyCursor).toBe("next");
    expect(showLatestPageAtBottom).not.toHaveBeenCalled();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      earlier,
      expect.objectContaining({
        id: "server-older",
        text: "Canonical older",
        contextAttachments: [{ label: "Obsidian context", detail: "Note" }],
      }),
      progress,
      expect.objectContaining({ id: "current", text: "Current" }),
    ]);
  });

  it.each(["loadLatest", "loadOlder"] as const)("keeps streaming and pending guidance when %s settles during a turn", async (method) => {
    const pending = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(() => pending.promise, { historyCursor: "cursor" });
    const loading = loader[method]();
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "running" });
    sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: "Hello" }));
    const steer = userDialogueFixture("steer", "Clarify", { clientId: "steer", turnId: "running" });
    sessionActor.send({ type: "thread-stream.pending-steer-added", item: steer });

    const canonicalUser = userDialogueFixture("external-user", "Live parent input", { turnId: "running" });
    for (const action of projectTurnRuntimeFact(sessionActor.getSnapshot(), {
      type: "thread-stream.user-message-observed",
      item: canonicalUser,
    }).events)
      sessionActor.send(action);
    pending.resolve(historyPage({ "older-turn": [message("older", "Earlier answer")], running: [canonicalUser] }));
    await loading;
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([steer]);
    sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: " world" }));
    const observed = projectTurnRuntimeFact(sessionActor.getSnapshot(), {
      type: "thread-stream.user-message-observed",
      item: { ...steer, id: "server-steer" },
    });
    for (const action of observed.events) sessionActor.send(action);

    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      expect.objectContaining({ id: "older" }),
      canonicalUser,
      expect.objectContaining({ id: "answer", text: "Hello world" }),
      expect.objectContaining({ id: "server-steer", text: "Clarify" }),
    ]);
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([]);
  });

  it.each(["loadLatest", "loadOlder"] as const)(
    "keeps an optimistic prompt in its turn when %s settles before acknowledgement",
    async (method) => {
      const pending = deferred<ThreadHistoryPage>();
      const { loader, sessionActor } = historyFixture(() => pending.promise, { historyCursor: "cursor" });
      const loading = loader[method]();
      const item = localUserDialogueItemFromInput({ id: "prompt", text: "Continue", codexInput: [] });
      sessionActor.send({ type: "turn.optimistic-started", target: { threadId: "thread", revision: 0 }, item });

      pending.resolve(historyPage({ "older-turn": [message("older", "Earlier answer")] }));
      await loading;
      expect(sessionActor.getSnapshot().context.threadStream.activeSegment?.items).toEqual([item]);
      sessionActor.send({
        type: "turn.start-acknowledged",
        target: { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision },
        anchorItemId: "prompt",
        turnId: "running",
      });

      expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
        expect.objectContaining({ id: "older" }),
        expect.objectContaining({ id: "prompt", text: "Continue", turnId: "running" }),
      ]);
    },
  );

  it("inserts missing history while keeping live progress in order and continuing the streamed answer", async () => {
    const pending = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(() => pending.promise);
    const loading = loader.loadLatest();
    const prompt = userMessage("prompt", "Explain the change", "running", "prompt-client");
    const followUp = userMessage("follow-up", "Include an example", "running", "follow-up-client");
    const progress = taskProgress("running");
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "running" });
    sessionActor.send({ type: "thread-stream.item-upserted", item: followUp });
    sessionActor.send({ type: "thread-stream.item-upserted", item: progress });
    sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: "Hello" }));

    pending.resolve(historyPage({ running: [prompt, followUp, message("answer", "Stale answer")] }));
    await loading;
    sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: " world" }));

    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      prompt,
      followUp,
      progress,
      expect.objectContaining({ id: "answer", text: "Hello world" }),
    ]);
  });

  it("adopts a prompt returned by history before the turn-start acknowledgement", async () => {
    const pending = deferred<ThreadHistoryPage>();
    const { loader, sessionActor } = historyFixture(() => pending.promise);
    const loading = loader.loadLatest();
    const local = localUserDialogueItemFromInput({ id: "local-user-prompt", clientId: "submission", text: "Continue", codexInput: [] });
    const server = userMessage("server-prompt", "Continue", "running", "submission");
    sessionActor.send({ type: "turn.optimistic-started", target: { threadId: "thread", revision: 0 }, item: local });
    const answer = message("answer", "Response", "running");
    pending.resolve(historyPage({ running: [server, answer] }));
    await loading;
    expect(sessionActor.getSnapshot().context.threadStream.activeSegment?.items).toEqual([server, answer]);
    sessionActor.send({
      type: "turn.start-acknowledged",
      target: { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision },
      turnId: "running",
      anchorItemId: local.id,
    });
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([server, answer]);
  });

  it("preserves automatic naming of the first running turn when fallback history arrives", async () => {
    const { loader, sessionActor } = historyFixture(async () => ({
      ...historyPage({ running: [] }),
      activeTurnId: "running",
    }));
    await loader.loadLatest();
    expect(sessionActor.getSnapshot().context.threadStream.hasPriorTurns).toBe(false);
  });

  it("clears loading state when the history port has no page", async () => {
    const readHistoryPage = vi.fn<HistoryPageReader>().mockResolvedValue(null);
    const { loader, sessionActor, addSystemMessage } = historyFixture(readHistoryPage);

    await loader.loadLatest();

    expect(readHistoryPage).toHaveBeenCalledWith("thread", null, 20);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionActor.getSnapshot().hasTag("loading-history")).toBe(false);
    expect(addSystemMessage).not.toHaveBeenCalled();
  });
});

type HistoryPageReader = ThreadHistorySource["readHistoryPage"];

function historyFixture(
  readHistoryPage: HistoryPageReader = async () => null,
  threadStream: { historyCursor?: string; stableItems?: readonly ThreadStreamItem[] } = {},
) {
  const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" }, threadStream }));
  const addSystemMessage = vi.fn();
  const showLatestPageAtBottom = vi.fn();
  const loader = new HistoryController({
    sessionActor,
    source: { readHistoryPage },
    addSystemMessage,
    showLatestPageAtBottom,
  });
  return { loader, sessionActor, addSystemMessage, showLatestPageAtBottom };
}

function message(id: string, text: string, turnId = "turn"): ThreadStreamItem {
  return assistantDialogueFixture(id, text, { turnId });
}

function userMessage(id: string, text: string, turnId: string, clientId: string, inherited = false): ThreadStreamItem {
  return userDialogueFixture(id, text, {
    copyText: text,
    turnId,
    clientId,
    ...(inherited
      ? {
          contextAttachments: [{ label: "Obsidian context", detail: "Note" }],
          provenance: { source: "localUser" as const, channel: "optimistic" as const, interaction: "prompt" as const, sourceId: clientId },
        }
      : {}),
  });
}

function applyForkDraft(sessionActor: ReturnType<typeof createChatSessionActor>, turnId: string): void {
  sessionActor.send({
    type: "panel.fork-draft-applied",
    preparation: {
      draft: {
        kind: "persistent",
        sourceThreadId: "source",
        boundary: { kind: "through-turn", turnId },
      },
      runtime: sessionActor.getSnapshot().context.runtime,
      display: { items: [message(turnId, turnId, turnId)], turnDiffs: new Map(), historyCursor: "source-older" },
    },
  });
}

function completeLiveTurn(sessionActor: ReturnType<typeof createChatSessionActor>): void {
  sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "running" });
  sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: "Hello" }));
  sessionActor.send({
    type: "turn.completed",
    turnId: "running",
    outcome: "completed",
    turnItems: [],
  });
}
