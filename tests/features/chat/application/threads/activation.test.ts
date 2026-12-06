import { setImmediate as nextTask } from "node:timers/promises";
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ThreadTokenUsage } from "../../../../../src/domain/runtime/usage";
import type { Thread as PanelThread } from "../../../../../src/domain/threads/model";
import { planChatInboundNotification } from "../../../../../src/features/chat/app-server/inbound/notification-plan";
import { activeThreadId, activeThreadState } from "../../../../../src/features/chat/application/state/model";
import type { ThreadResumeEffects } from "../../../../../src/features/chat/application/threads/activation";
import { projectTurnRuntimeFact } from "../../../../../src/features/chat/application/turns/runtime-fact-projection";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { appServerTurnFixture } from "../../../../support/app-server-records";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumeSnapshot as activation, createThreadActivationFixture } from "../../support/activation";
import { applyPersistentForkFixture, resumedThreadFixture } from "../../support/activation-event";
import { userDialogueFixture } from "../../support/dialogue";
import { threadActivationFixture } from "../../support/thread-activation";
import { historyPage, historyPageSize, taskProgressFixture as taskProgress } from "../../support/thread-stream";
import { transcriptFromItems } from "../../support/transcript";

describe("ThreadActivation", () => {
  it("settles callers of a superseded open even when a later request targets the same thread", async () => {
    const { sessionActor, commands, resumeThread } = createThreadActivationFixture();
    const callers: Promise<boolean>[] = [];
    const sub = sessionActor.subscribe(({ context }) => {
      if (context.composer.draft !== "go") return;
      if (!callers.length) {
        callers.push(commands.activate("a"), commands.activate("a"), commands.activate("b"), commands.activate("a"));
      } else if (callers.length === 4 && context.resumeAttempt?.threadId === "a") {
        callers.push(commands.activate("a"));
      }
    });
    sessionActor.send({ type: "composer.draft-set", draft: "go" });
    await expect(Promise.all(callers)).resolves.toEqual([false, false, false, true, true]);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("a");
    expect(resumeThread).toHaveBeenCalledExactlyOnceWith("a", expect.any(Function));
    sub.unsubscribe();
  });

  it("does not hydrate a different incarnation of the resumed thread", async () => {
    const { commands, sessionActor, host, readHistoryPage } = createThreadActivationFixture();
    const sub = sessionActor.subscribe((snapshot) => {
      if (!snapshot.matches({ display: "active" })) return;
      sub.unsubscribe();
      sessionActor.send({ type: "active-thread.cleared" });
      sessionActor.send({ type: "active-thread.resumed", ...threadActivationFixture(panelThreadFixture({ id: "thread" })) });
    });
    await expect(commands.activate("thread")).resolves.toBe(false);
    expect(host.notifyActiveThreadIdentityChanged).not.toHaveBeenCalled();
    expect(readHistoryPage).not.toHaveBeenCalled();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
  });

  it("drops adopted hydration when disconnected before the subscription boundary releases", async () => {
    const { commands, sessionActor, readHistoryPage } = createThreadActivationFixture({
      withThreadActivation: async (_threadId, operation) => {
        const result = await operation(() => true);
        sessionActor.send({ type: "connection.scoped-cleared" });
        return result;
      },
    });
    await expect(commands.activate("thread")).resolves.toBe(false);
    expect(readHistoryPage).not.toHaveBeenCalled();
  });

  it("only publishes the latest selection across sampled resume completion orders", async () => {
    const selections = fc
      .array(fc.record({ thread: fc.constantFrom("a", "b"), fail: fc.boolean() }), { minLength: 2, maxLength: 8, size: "max" })
      .chain((choices) =>
        fc.record({
          // Consecutive targets differ so activate starts a new request; later
          // selections can return to an earlier ID with a distinct history marker.
          choices: fc.constant(choices.map((choice, index) => ({ ...choice, thread: `${choice.thread}-${index % 2}` }))),
          order: fc.shuffledSubarray(
            choices.map((_, index) => index),
            { minLength: choices.length, maxLength: choices.length },
          ),
        }),
      );
    await expect(
      fc.assert(
        fc.asyncProperty(selections, async ({ choices, order }) => {
          const replies: ReturnType<typeof deferred<void>>[] = [];
          const resumeThread = vi.fn<ThreadResumeEffects["resumeThread"]>(async (threadId, adopt) => {
            const index = replies.length;
            const reply = deferred<void>();
            replies.push(reply);
            await reply.promise;
            adopt(
              activation(threadId, {
                initialHistoryPage: historyPage({ turn: [message(`reply-${index}`, `Response ${index}`, "assistant")] }),
              }),
            );
          });
          const { commands, sessionActor, host, recordResumedThread, readHistoryPage } = createThreadActivationFixture({
            effects: { resumeThread },
          });
          const openings: Promise<boolean>[] = [];
          try {
            for (const choice of choices) {
              openings.push(commands.activate(choice.thread));
              await waitForAsyncWork(() => expect(replies).toHaveLength(openings.length));
            }
            let expectedThread: string | null = null;
            let expectedItems: string[] = [];
            for (const index of order) {
              const choice = choices[index];
              const reply = replies[index];
              if (!choice || !reply) throw new Error("Missing generated resume");
              if (choice.fail) reply.reject(new Error("Generated resume failure"));
              else reply.resolve();
              const latest = index === choices.length - 1;
              await expect(openings[index]).resolves.toBe(latest && !choice.fail);
              if (latest && !choice.fail) {
                expectedThread = choice.thread;
                expectedItems = [`reply-${index}`];
              }
              expect(activeThreadId(sessionActor.getSnapshot())).toBe(expectedThread);
              expect(
                sessionActor
                  .getSnapshot()
                  .context.threadStream.history.items.filter((item) => item.kind === "dialogue")
                  .map((item) => item.id),
              ).toEqual(expectedItems);
            }
            const expectedRecords = order.filter((index) => !choices[index]?.fail).map((index) => choices[index]?.thread);
            expect(recordResumedThread.mock.calls.map(([thread]) => thread.id)).toEqual(expectedRecords);
            expect(host.notifyActiveThreadIdentityChanged).toHaveBeenCalledTimes(choices.at(-1)?.fail ? 0 : 1);
            expect(host.addSystemMessage).toHaveBeenCalledTimes(choices.at(-1)?.fail ? 1 : 0);
            expect(readHistoryPage).not.toHaveBeenCalled();
          } finally {
            sessionActor.send({ type: "panel.disposed" });
            for (const reply of replies) reply.resolve();
            await Promise.all(openings);
          }
        }),
        { numRuns: 200 },
      ),
    ).resolves.toBeUndefined();
  });

  it.each(["connection", "resume"] as const)("retires the old %s when a panel restores the same thread again", async (stage) => {
    const gate = deferred<void>();
    const ensureConnected = vi.fn(async () => true);
    const { commands, sessionActor, resumeThread, recordResumedThread, host } = createThreadActivationFixture({ ensureConnected });
    if (stage === "connection")
      ensureConnected.mockImplementationOnce(async () => {
        await gate.promise;
        return true;
      });
    else
      resumeThread.mockImplementationOnce(async (id, adopt) => {
        await gate.promise;
        adopt(activation(id, { initialHistoryPage: historyPage({ turn: [message("stale", "Old reply", "assistant")] }) }));
      });
    const restore = (threadId: string) => sessionActor.send({ type: "panel.restored-thread-applied", threadId, fallbackTitle: null });
    restore("a");
    const opening = commands.ensureRestoredThreadLoaded();
    await waitForAsyncWork(() => expect(stage === "connection" ? ensureConnected : resumeThread).toHaveBeenCalledOnce());
    if (stage === "resume") restore("b");
    restore("a");
    sessionActor.send({ type: "composer.draft-set", draft: "Keep this draft" });

    await expect(opening).resolves.toBe(false);
    expect(sessionActor.getSnapshot().context.composer.draft).toBe("Keep this draft");
    if (stage === "connection") await commands.ensureRestoredThreadLoaded();
    const beforeReply = sessionActor.getSnapshot();
    gate.resolve();
    await nextTask();
    expect(sessionActor.getSnapshot().context.threadStream).toEqual(beforeReply.context.threadStream);
    expect(sessionActor.getSnapshot().context.composer.draft).toBe(beforeReply.context.composer.draft);
    expect(sessionActor.getSnapshot().matches({ display: "awaiting-resume" })).toBe(stage === "resume");
    if (stage === "resume") await commands.ensureRestoredThreadLoaded();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("a");
    expect(recordResumedThread).toHaveBeenCalledTimes(stage === "resume" ? 2 : 1);
    expect(resumeThread).toHaveBeenCalledTimes(stage === "resume" ? 2 : 1);
    expect(host.notifyActiveThreadIdentityChanged).toHaveBeenCalledOnce();
  });

  it.each(["reselect", "focus"] as const)("preserves explicit navigation intent across %s", async (action) => {
    const { commands, resumeThread, sessionActor, recordResumedThread } = createThreadActivationFixture();
    if (action === "focus") sessionActor.send({ type: "panel.restored-thread-applied", threadId: "first", fallbackTitle: null });
    else await commands.activate("first");
    const delayed = deferred<void>();
    resumeThread.mockImplementationOnce(async (threadId, adopt) => {
      await delayed.promise;
      adopt(activation(threadId));
    });
    const opening = commands.activate("second");
    await waitForAsyncWork(() => expect(resumeThread).toHaveBeenLastCalledWith("second", expect.any(Function)));

    await expect(commands.activate(action === "reselect" ? "first" : undefined)).resolves.toBe(true);
    delayed.resolve(undefined);

    await expect(opening).resolves.toBe(action === "focus");
    expect(activeThreadId(sessionActor.getSnapshot())).toBe(action === "reselect" ? "first" : "second");
    expect(recordResumedThread).toHaveBeenLastCalledWith(activation("second").activation.thread);
  });

  it.each(["empty", "restored"] as const)(
    "shares activation and repeated selections through history hydration from %s",
    async (initial) => {
      const connecting = deferred<boolean>();
      const history = deferred<ThreadHistoryPage>();
      const { commands, sessionActor, resumeThread, readHistoryPage } = createThreadActivationFixture({
        ensureConnected: () => connecting.promise,
      });
      readHistoryPage.mockReturnValue(history.promise);
      if (initial === "restored") sessionActor.send({ type: "panel.restored-thread-applied", threadId: "thread", fallbackTitle: "Saved" });
      expect(resumeThread).not.toHaveBeenCalled();

      const restoring = initial === "restored" ? commands.ensureRestoredThreadLoaded() : commands.activate("thread");
      const opening = commands.activate("thread");
      connecting.resolve(true);
      await waitForAsyncWork(() => expect(readHistoryPage).toHaveBeenCalledOnce());
      let selected = false;
      const reselecting = commands.activate("thread").then((result) => {
        selected = result;
      });
      await Promise.resolve();
      expect(selected).toBe(false);
      await expect(commands.ensureRestoredThreadLoaded()).resolves.toBe(true);
      expect(selected).toBe(false);
      history.resolve(historyPage({ turn: [message("answer", "Restored answer", "assistant")] }, "older"));

      await expect(restoring).resolves.toBe(true);
      await expect(opening).resolves.toBe(true);
      await reselecting;
      expect(selected).toBe(true);
      expect(resumeThread).toHaveBeenCalledOnce();
      expect(readHistoryPage).toHaveBeenCalledOnce();
      expect(sessionActor.getSnapshot().context.threadStream).toMatchObject({
        historyCursor: "older",
        history: { items: [expect.objectContaining({ text: "Restored answer" })] },
      });
    },
  );

  it("keeps the active thread and draft after a failed selection, then allows retry", async () => {
    const { commands, sessionActor, resumeThread, host } = createThreadActivationFixture();
    await commands.activate("first");
    sessionActor.send({ type: "composer.draft-set", draft: "Keep this draft" });
    resumeThread.mockRejectedValueOnce(new Error("Resume failed"));

    await expect(commands.activate("second")).resolves.toBe(false);

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("first");
    expect(sessionActor.getSnapshot().context.composer.draft).toBe("Keep this draft");
    expect(host.addSystemMessage).toHaveBeenCalledWith("Resume failed");
    await expect(commands.activate("second")).resolves.toBe(true);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("second");
  });

  it("resumes the thread and loads its latest history", async () => {
    const response = activation("thread");
    const { commands, host, recordResumedThread, readHistoryPage, resumeThread, sessionActor } = createThreadActivationFixture({
      response: {
        ...response,
        activation: { ...response.activation, canAcceptDirectInput: false },
      },
    });

    await commands.activate("thread");

    expect(resumeThread).toHaveBeenCalledWith("thread", expect.any(Function));
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
    expect(readHistoryPage).toHaveBeenCalledWith("thread", null, historyPageSize);
    expect(host.notifyActiveThreadIdentityChanged).toHaveBeenCalledOnce();
    expect(recordResumedThread).toHaveBeenCalledWith(response.activation.thread);
    expect(activeThreadState(sessionActor.getSnapshot())?.canAcceptDirectInput).toBe(false);
  });

  it("keeps older pages and a completed turn received between resume adoption and hydration", async () => {
    const prompt = message("prompt", "Hello", "user");
    const earlier = { ...message("earlier", "Earlier answer", "assistant"), turnId: "older-turn" };
    const answer = message("answer", "Done", "assistant");
    const initialHistoryPage = { ...historyPage({ turn: [prompt] }, "older"), activeTurnId: "turn" };
    const { commands, host, sessionActor, readHistoryPage, showLatestPageAtBottom } = createThreadActivationFixture({
      effects: {
        resumeThread: async (threadId, adopt) => {
          adopt(activation(threadId, { initialHistoryPage }));
          await host.history.loadOlder();
          const completion = projectTurnRuntimeFact(sessionActor.getSnapshot(), {
            type: "turn.completed",
            threadId,
            turnId: "turn",
            outcome: "completed",
            turnItems: [prompt, answer],
            completedTurnTranscriptSummary: null,
          });
          for (const action of completion.events) sessionActor.send(action);
        },
      },
    });
    readHistoryPage.mockResolvedValue(historyPage({ "older-turn": [earlier] }, "earliest"));
    await commands.activate("thread");

    expect(sessionActor.getSnapshot().context.threadStream).toMatchObject({
      history: transcriptFromItems([earlier, prompt, answer]),
      historyCursor: "earliest",
    });
    expect(showLatestPageAtBottom).toHaveBeenCalledOnce();
    expect(readHistoryPage).toHaveBeenCalledExactlyOnceWith("thread", "older", historyPageSize);
  });

  it.each([
    { label: "turns with no display items", page: historyPage({ invisible: [] }), titles: 0 },
    { label: "only the running turn", page: { ...historyPage({ "replayed-turn": [] }), activeTurnId: "replayed-turn" }, titles: 1 },
    {
      label: "a running turn with older pages",
      page: { ...historyPage({ "replayed-turn": [] }, "older"), activeTurnId: "replayed-turn" },
      titles: 0,
    },
    { label: "an empty page", page: historyPage({}), titles: 1 },
    { label: "no embedded page", page: null, titles: 1 },
    { label: "no embedded page after a known turn", page: null, titles: 0, reconnect: true },
  ])("restores first-turn title eligibility before replay with $label", async ({ page, titles, reconnect }) => {
    let plannedTitles: number | undefined;
    const { commands, sessionActor, showLatestPageAtBottom } = createThreadActivationFixture({
      effects: {
        resumeThread: async (threadId, adopt) => {
          adopt(activation(threadId, { initialHistoryPage: page }));
          sessionActor.send({ type: "turn.started", threadId, turnId: "replayed-turn" });
          const { effects } = planChatInboundNotification(
            sessionActor.getSnapshot(),
            {
              method: "turn/completed",
              params: { threadId, turn: appServerTurnFixture({ id: "replayed-turn", status: "completed", itemsView: "full", items: [] }) },
            },
            () => "item",
          );
          plannedTitles = effects.length;
          expect(showLatestPageAtBottom).not.toHaveBeenCalled();
        },
      },
    });

    if (reconnect) {
      sessionActor.send(resumedThreadFixture("thread"));
      sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "prior" });
      sessionActor.send({ type: "turn.completed", turnId: "prior", outcome: "completed", turnItems: [] });
      sessionActor.send({ type: "connection.scoped-cleared" });
    }
    await commands.activate("thread");
    expect(plannedTitles).toBe(titles);
    expect(showLatestPageAtBottom).toHaveBeenCalledOnce();
  });

  it.each([false, true])("hydrates fork display artifacts and user context (initial page: %s)", async (initial) => {
    const displayUser = userDialogueFixture("local-user", "Read [[Note]]", {
      copyText: "Read [[Note]]",
      turnId: "turn",
      clientId: "submission",
      contextAttachments: [{ label: "Obsidian context", detail: "Note" }],
      referencedFiles: [{ name: "Note", path: "Note.md" }],
      provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: "submission" },
    }) satisfies ThreadStreamItem;
    const serverUser = userDialogueFixture("server-user", "Read [[Note]]", {
      copyText: "Read [[Note]]",
      turnId: "turn",
      clientId: "submission",
    }) satisfies ThreadStreamItem;
    const progress = taskProgress("turn");
    const page = historyPage({ turn: [serverUser, message("answer", "Done", "assistant")] });
    const response = activation("thread", { initialHistoryPage: initial ? page : null });
    const { commands, sessionActor, readHistoryPage } = createThreadActivationFixture({ response });
    if (!initial) readHistoryPage.mockResolvedValue(page);

    await commands.activate("thread", {
      history: transcriptFromItems([displayUser, progress]),
    });

    expect(readHistoryPage.mock.calls).toEqual(initial ? [] : [["thread", null, 20]]);
    const state = sessionActor.getSnapshot();
    expect(state.context.threadStream.history.items).toEqual([
      expect.objectContaining({
        id: "server-user",
        contextAttachments: displayUser.contextAttachments,
        referencedFiles: displayUser.referencedFiles,
      }),
      progress,
      expect.objectContaining({ id: "answer", text: "Done" }),
    ]);
  });

  it.each(["page", "error"])("ignores an old history %s while the next resume is pending", async (outcome) => {
    const { commands, sessionActor, host, readHistoryPage, resumeThread } = createThreadActivationFixture();
    const pending = deferred<ThreadHistoryPage>();
    const resume = deferred<void>();
    sessionActor.send(resumedThreadFixture("old"));
    readHistoryPage.mockReturnValueOnce(pending.promise);
    resumeThread.mockImplementationOnce(async (id, adopt) => {
      await resume.promise;
      adopt(activation(id, { initialHistoryPage: historyPage({ turn: [userDialogueFixture("new-prompt", "New")] }) }));
    });
    const oldRead = host.history.loadLatest();
    const opening = commands.activate("new");
    try {
      await waitForAsyncWork(() => expect(resumeThread).toHaveBeenCalledOnce());
      if (outcome === "page") pending.resolve(historyPage({ turn: [userDialogueFixture("old-prompt", "Old")] }));
      else pending.reject(new Error("Obsolete error"));
      await oldRead;
      await nextTask();
      expect(activeThreadId(sessionActor.getSnapshot())).toBe("old");
      expect(sessionActor.getSnapshot().context.threadStream.history.items).toEqual([]);
      expect(host.addSystemMessage).not.toHaveBeenCalled();
      resume.resolve();
      await expect(opening).resolves.toBe(true);
      expect(sessionActor.getSnapshot().context.threadStream.history.items.map((item) => item.id)).toEqual(["new-prompt"]);
    } finally {
      resume.resolve();
      sessionActor.stop();
    }
  });

  it("does not publish completion work after its activation is superseded", async () => {
    const history = deferred<ThreadHistoryPage>();
    const { commands, sessionActor, readHistoryPage } = createThreadActivationFixture();
    readHistoryPage.mockReturnValueOnce(history.promise);
    const resumed = commands.activate("thread");
    await vi.waitFor(() => expect(readHistoryPage).toHaveBeenCalledOnce());
    sessionActor.send(resumedThreadFixture(panelThread("other")));
    const streamBeforeReply = sessionActor.getSnapshot().context.threadStream;
    history.resolve(historyPage({ turn: [message("answer", "Old answer", "assistant")] }));
    await expect(resumed).resolves.toBe(false);
    expect(sessionActor.getSnapshot().context.threadStream).toEqual(streamBeforeReply);
  });

  it("does not change active thread when the resume port has no snapshot", async () => {
    const { commands, readHistoryPage, resumeThread, sessionActor } = createThreadActivationFixture({ response: null });

    await commands.activate("thread");

    expect(resumeThread).toHaveBeenCalledWith("thread", expect.any(Function));
    expect(activeThreadId(sessionActor.getSnapshot())).toBeNull();
    expect(readHistoryPage).not.toHaveBeenCalled();
  });

  it("does not invoke an older resume after a newer intent wins during connection", async () => {
    const firstConnection = deferred<boolean>();
    const resumeThread = vi.fn<ThreadResumeEffects["resumeThread"]>().mockImplementation(async (threadId, adopt) => {
      adopt(activation(threadId));
    });
    const ensureConnected = vi.fn().mockReturnValueOnce(firstConnection.promise).mockResolvedValue(true);
    const { commands, sessionActor } = createThreadActivationFixture({
      effects: { resumeThread },
      ensureConnected,
    });

    const firstResume = commands.activate("first");
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    await expect(commands.activate("second")).resolves.toBe(true);
    firstConnection.resolve(true);
    await expect(firstResume).resolves.toBe(false);

    expect(resumeThread).toHaveBeenCalledExactlyOnceWith("second", expect.any(Function));
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("second");
  });

  it("settles the original selection and joiners when the session stops during connection", async () => {
    const connecting = deferred<boolean>();
    const { commands, sessionActor, resumeThread } = createThreadActivationFixture({ ensureConnected: () => connecting.promise });
    const original = commands.activate("thread");
    const joined = commands.activate("thread");
    sessionActor.stop();
    await expect(Promise.all([original, joined])).resolves.toEqual([false, false]);
    connecting.resolve(true);
    await nextTask();
    expect(resumeThread).not.toHaveBeenCalled();
  });

  it("records the late resume while a persistent fork is being created", async () => {
    const ready = deferred<void>();
    const { commands, sessionActor, resumeThread, recordResumedThread } = createThreadActivationFixture();
    applyPersistentForkFixture(sessionActor);
    resumeThread.mockImplementationOnce(async (threadId, adopt) => {
      await ready.promise;
      adopt(activation(threadId));
    });
    const opening = commands.activate("other");
    await waitForAsyncWork(() => expect(resumeThread).toHaveBeenCalledOnce());
    sessionActor.send({ type: "creation.requested", revision: sessionActor.getSnapshot().context.panelTargetRevision });
    ready.resolve();
    await expect(opening).resolves.toBe(false);
    expect(sessionActor.getSnapshot().matches({ display: { "fork-draft": "creating" } })).toBe(true);
    expect(recordResumedThread).toHaveBeenCalledWith(expect.objectContaining({ id: "other" }));
  });

  it("records a resumed thread without replacing a turn started during resume", async () => {
    const response = activation("other");
    const pendingResume = deferred<Awaited<ReturnType<ThreadResumeEffects["resumeThread"]>>>();
    const effect = vi.fn<ThreadResumeEffects["resumeThread"]>(async (_threadId, adopt) => {
      await pendingResume.promise;
      adopt(response);
    });
    const { commands, host, recordResumedThread, sessionActor, readHistoryPage } = createThreadActivationFixture({
      effects: { resumeThread: effect },
    });
    sessionActor.send({ type: "active-thread.resumed", ...activation("active").activation });
    const pending = commands.activate("other");
    await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce());
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });
    pendingResume.resolve(undefined);
    await expect(pending).resolves.toBe(false);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("active");
    expect(sessionActor.getSnapshot().context.activeTurn.turnId).toBe("turn");
    expect(recordResumedThread).toHaveBeenCalledWith(response.activation.thread);
    expect(host.notifyActiveThreadIdentityChanged).not.toHaveBeenCalled();
    expect(readHistoryPage).not.toHaveBeenCalled();
  });

  it("does not switch threads while a different turn is busy", async () => {
    const { commands, host, resumeThread, sessionActor } = createThreadActivationFixture();
    sessionActor.send(resumedThreadFixture(panelThread("active")));
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });

    await commands.activate("other");

    expect(resumeThread).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith("Finish or interrupt the current turn before switching threads.");
  });

  it("keeps a queued switch refusal out of a newly restored conversation", async () => {
    const { commands, host, sessionActor } = createThreadActivationFixture();
    sessionActor.send(resumedThreadFixture(panelThread("active")));
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });
    let pending: Promise<boolean> | undefined;
    const subscription = sessionActor
      .select((state) => state.context.composer.draft)
      .subscribe((draft) => {
        if (draft !== "switch") return;
        pending = commands.activate("other");
        sessionActor.send({ type: "panel.restored-thread-applied", threadId: "restored", fallbackTitle: null });
      });
    sessionActor.send({ type: "composer.draft-set", draft: "switch" });
    await expect(pending).resolves.toBe(false);
    expect(host.addSystemMessage).not.toHaveBeenCalled();
    subscription.unsubscribe();
  });

  it("recovers rollout token usage without blocking latest history loading", async () => {
    const response = activation("thread", { rolloutPath: "/tmp/rollout.jsonl" });
    const recovery = deferred<ThreadTokenUsage | null>();
    const recoverTokenUsageFromRollout = vi.fn().mockReturnValue(recovery.promise);
    const { commands, readHistoryPage, sessionActor } = createThreadActivationFixture({ response, recoverTokenUsageFromRollout });

    await expect(commands.activate("thread")).resolves.toBe(true);

    expect(recoverTokenUsageFromRollout).toHaveBeenCalledWith("/tmp/rollout.jsonl");
    expect(readHistoryPage).toHaveBeenCalledWith("thread", null, historyPageSize);
    expect(activeThreadState(sessionActor.getSnapshot())?.tokenUsage).toBeNull();

    recovery.resolve(tokenUsageFixture(42));
    await Promise.resolve();

    expect(activeThreadState(sessionActor.getSnapshot())?.tokenUsage).toMatchObject({ last: { inputTokens: 42 } });
  });

  it("ignores stale rollout token usage recovery", async () => {
    const first = activation("thread", { rolloutPath: "/tmp/thread.jsonl" });
    const second = activation("other");
    const recovery = deferred<ThreadTokenUsage | null>();
    const recoverTokenUsageFromRollout = vi.fn().mockReturnValue(recovery.promise);
    const { commands, sessionActor } = createThreadActivationFixture({ response: first, recoverTokenUsageFromRollout });

    await commands.activate("thread");
    sessionActor.send(resumedThreadFixture(second.activation.thread));

    recovery.resolve(tokenUsageFixture(42));
    await Promise.resolve();

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("other");
    expect(activeThreadState(sessionActor.getSnapshot())?.tokenUsage).toBeNull();
  });

  it("does not let late rollout token usage recovery overwrite live token usage", async () => {
    const response = activation("thread", { rolloutPath: "/tmp/rollout.jsonl" });
    const recovery = deferred<ThreadTokenUsage | null>();
    const recoverTokenUsageFromRollout = vi.fn().mockReturnValue(recovery.promise);
    const { commands, sessionActor } = createThreadActivationFixture({ response, recoverTokenUsageFromRollout });

    await commands.activate("thread");
    sessionActor.send({ type: "active-thread.token-usage-set", tokenUsage: tokenUsageFixture(99) });

    recovery.resolve(tokenUsageFixture(42));
    await Promise.resolve();

    expect(activeThreadState(sessionActor.getSnapshot())?.tokenUsage).toMatchObject({ last: { inputTokens: 99 } });
  });

  it("ignores rollout token usage recovery failures", async () => {
    const response = activation("thread", { rolloutPath: "/tmp/rollout.jsonl" });
    const recovery = deferred<ThreadTokenUsage | null>();
    const recoverTokenUsageFromRollout = vi.fn().mockReturnValue(recovery.promise);
    const { commands, host, sessionActor } = createThreadActivationFixture({ response, recoverTokenUsageFromRollout });

    await expect(commands.activate("thread")).resolves.toBe(true);
    expect(recoverTokenUsageFromRollout).toHaveBeenCalledWith("/tmp/rollout.jsonl");
    const publicationsBeforeRecovery = [...vi.mocked(host.addSystemMessage).mock.calls];

    recovery.reject(new Error("read failed"));
    await recovery.promise.catch(() => undefined);

    expect(activeThreadState(sessionActor.getSnapshot())?.tokenUsage).toBeNull();
    expect(vi.mocked(host.addSystemMessage).mock.calls).toEqual(publicationsBeforeRecovery);
  });
});

function panelThread(id: string): PanelThread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
  });
}

function message(id: string, text: string, role: "assistant" | "user"): ThreadStreamItem {
  return role === "user"
    ? { id, kind: "dialogue", role, text, dialogueKind: "user", turnId: "turn" }
    : { id, kind: "dialogue", role, text, dialogueKind: "assistantResponse", dialogueState: "completed", turnId: "turn" };
}

function tokenUsageFixture(inputTokens: number): ThreadTokenUsage {
  return {
    last: { inputTokens, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0, totalTokens: inputTokens + 2 },
    total: { inputTokens, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0, totalTokens: inputTokens + 2 },
    modelContextWindow: 1000,
  };
}
