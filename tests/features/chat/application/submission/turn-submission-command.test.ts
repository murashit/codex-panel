import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { codexTextInput as textInput } from "../../../../../src/domain/input/input";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { PreparedInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { createLocalIdSource } from "../../../../../src/features/chat/application/local-id-source";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import type { PendingWebSubmission } from "../../../../../src/features/chat/application/state/pending-submission";
import { SubmissionInput } from "../../../../../src/features/chat/application/submission/input-claim";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import {
  createTurnSubmissionCommand,
  type TurnSubmissionCommandHost,
  type TurnSubmissionRequest,
} from "../../../../../src/features/chat/application/submission/turn-submission-command";
import { createThreadStartCommand } from "../../../../../src/features/chat/application/threads/thread-start-command";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadActivationFixture } from "../../../../support/thread-activation";
import { createThreadActivationFixture } from "../../support/activation";
import { openSideChatFixture, resumedThreadFixture } from "../../support/activation-event";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { createInput } from "../../support/composer-input-fixture";
import { userDialogueFixture } from "../../support/dialogue";
import { sessionStreamItems } from "../../support/thread-stream";
import { pendingWebSubmissionFixture } from "../../support/web-submission";

const preparedText = (text: string): PreparedInput => ({ text, input: textInput(text) });
const completed = <T>(value: T): EffectOutcome<T> => ({ kind: "completed", value });
const notStarted = <T>(): EffectOutcome<T> => ({ kind: "not-started" });

function webSubmissionRequest(item: PendingWebSubmission["item"]) {
  return { preparedInput: preparedText(item.text), pendingSubmissionId: item.id };
}

function claimedCommand(host: TurnSubmissionCommandHost) {
  const command = createTurnSubmissionCommand(host);
  return {
    sendTurnText: (request: Omit<TurnSubmissionRequest, "submissionClaim"> & Partial<Pick<TurnSubmissionRequest, "submissionClaim">>) =>
      command.sendTurnText({
        ...request,
        submissionClaim:
          request.submissionClaim ??
          new SubmissionInput(
            request.preparedInput.text,
            emptyComposerInputSnapshot(),
            () => host.sessionActor.getSnapshot(),
            () => {},
          ),
      }),
  };
}

function thread(id: string): Thread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
  });
}

type TurnSubmissionHostOverrides = Partial<TurnSubmissionCommandHost>;

function createHost(overrides: TurnSubmissionHostOverrides = {}) {
  const sessionActor = createChatSessionActor();
  const startTurn = vi.fn().mockResolvedValue(completed({ turnId: "turn" }));
  const steerTurn = vi.fn().mockResolvedValue(completed(undefined));
  const host: TurnSubmissionCommandHost = {
    forkReplacement: { beginPublication: vi.fn(), latestTurnId: vi.fn(), archiveSource: vi.fn(), notify: vi.fn() },
    sessionActor,
    ensureConnected: vi.fn().mockResolvedValue(true),
    turnPort: {
      startTurn,
      steerTurn,
      interruptTurn: vi.fn().mockResolvedValue(true),
    },
    ensureRestoredThreadLoaded: vi.fn().mockResolvedValue(true),
    startThread: vi.fn().mockImplementation(async () => {
      resumeThread(sessionActor, true);
      return { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
    }),
    applyPendingThreadSettings: vi.fn().mockResolvedValue(true),
    setStatus: vi.fn(),
    addSystemMessage: vi.fn(),
    ...overrides,
    localItemIds: overrides.localItemIds ?? createLocalIdSource(),
  };
  return { host, startTurn, sessionActor, steerTurn };
}

function resumeThread(sessionActor: ReturnType<typeof createChatSessionActor>, created = false, threadId = "thread") {
  sessionActor.send({
    ...threadActivationFixture(thread(threadId)),
    type: created ? "active-thread.created" : "active-thread.resumed",
  });
}

function resumeSubagentThread(sessionActor: ReturnType<typeof createChatSessionActor>, canAcceptDirectInput: boolean | null = null) {
  const child: Thread = {
    ...thread("child"),
    provenance: {
      kind: "subagent",
      parentThreadId: "parent",
    },
  };
  sessionActor.send(resumedThreadFixture(child, { canAcceptDirectInput }));
}

describe("TurnSubmissionCommand", () => {
  it("revalidates the send target after publishing the optimistic prompt", async () => {
    const { host, sessionActor, startTurn } = createHost();
    resumeThread(sessionActor);
    const subscription = sessionActor.subscribe(() => {
      if (!sessionActor.getSnapshot().matches({ active: "starting" })) return;
      subscription.unsubscribe();
      sessionActor.send({ type: "active-thread.cleared" });
      resumeThread(sessionActor);
    });
    await expect(claimedCommand(host).sendTurnText({ preparedInput: preparedText("original") })).resolves.toBe(false);
    expect(startTurn).not.toHaveBeenCalled();
  });

  it.each([false, true])("submits after restoration only while its target is current (replaced: %s)", async (replaced) => {
    const { host, startTurn, sessionActor } = createHost();
    const resume = deferred<boolean>();
    const ensureConnected = vi.fn(() => resume.promise);
    const { commands: activation } = createThreadActivationFixture({ sessionActor, ensureConnected });
    host.ensureRestoredThreadLoaded = () => activation.ensureRestoredThreadLoaded();
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "first", fallbackTitle: null });
    const commands = claimedCommand(host);

    const submitting = commands.sendTurnText({ preparedInput: preparedText("hello") });
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    if (replaced) sessionActor.send({ type: "panel.restored-thread-applied", threadId: "second", fallbackTitle: null });
    resume.resolve(true);

    await expect(submitting).resolves.toBe(!replaced);
    expect(host.startThread).not.toHaveBeenCalled();
    const expectedTurn = { threadId: "first", input: textInput("hello"), clientUserMessageId: expect.any(String) };
    expect(startTurn.mock.calls).toEqual(replaced ? [] : [[expectedTurn]]);
  });

  it("does not submit to an old thread after the panel changes during connection", async () => {
    const connection = deferred<boolean>();
    const ensureConnected = vi.fn(() => connection.promise);
    const { host, startTurn, sessionActor } = createHost({
      ensureConnected,
    });
    resumeThread(sessionActor, undefined, "first");
    const commands = claimedCommand(host);

    const submitting = commands.sendTurnText({ preparedInput: preparedText("hello") });
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    resumeThread(sessionActor, undefined, "second");
    connection.resolve(true);

    await expect(submitting).resolves.toBe(false);
    expect(startTurn).not.toHaveBeenCalled();
    expect(host.applyPendingThreadSettings).not.toHaveBeenCalled();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("second");
  });

  it("blocks direct turn submission after a restored thread resolves to a subagent", async () => {
    const { host, startTurn, sessionActor } = createHost({
      ensureRestoredThreadLoaded: vi.fn().mockImplementation(async () => {
        resumeSubagentThread(sessionActor);
        return true;
      }),
    });
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "child", fallbackTitle: "Agent" });
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("hello") })).resolves.toBe(false);

    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith("Messages are unavailable in agent threads. Start a new chat to continue.");
  });

  it("submits to a subagent when the loaded server capability allows direct input", async () => {
    const { host, startTurn, sessionActor } = createHost();
    resumeSubagentThread(sessionActor, true);
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("hello") })).resolves.toBe(true);

    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: "child", input: textInput("hello") }));
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not start a turn when the loaded thread rejects direct input", async () => {
    const { host, startTurn, sessionActor } = createHost();
    sessionActor.send(resumedThreadFixture(thread("thread"), { canAcceptDirectInput: false }));
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("hello") })).resolves.toBe(false);

    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith("This thread cannot accept messages.");
  });

  it("starts a side-chat turn when no pending runtime setting needs port", async () => {
    const { host, startTurn, sessionActor } = createHost();
    openSideChatFixture(sessionActor, "side");
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("hello") })).resolves.toBe(true);

    expect(host.applyPendingThreadSettings).toHaveBeenCalledOnce();
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: "side", input: textInput("hello") }));
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("creates a thread, applies pending settings, and submits prepared input with optimistic history", async () => {
    const settings = deferred<boolean>();
    const { host, startTurn, sessionActor } = createHost({ applyPendingThreadSettings: vi.fn(() => settings.promise) });
    const text = 'fix [[notes/Alpha]] `"selected text"`';
    const input = [
      { type: "text" as const, text },
      { type: "fileReference" as const, name: "Alpha", path: "notes/Alpha.md" },
      { type: "additionalContext" as const, key: "codex_panel_obsidian_context", kind: "untrusted" as const, value: "selected text" },
    ];
    const submitting = claimedCommand(host).sendTurnText({ preparedInput: { text, input } });
    await vi.waitFor(() => expect(host.applyPendingThreadSettings).toHaveBeenCalledOnce());

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
    expect(startTurn).not.toHaveBeenCalled();
    settings.resolve(true);
    await expect(submitting).resolves.toBe(true);

    expect(startTurn).toHaveBeenCalledWith({ threadId: "thread", input, clientUserMessageId: expect.any(String) });
    expect(sessionStreamItems(sessionActor.getSnapshot())[0]).toMatchObject({
      kind: "dialogue",
      text,
      referencedFiles: [{ name: "Alpha", path: "notes/Alpha.md" }],
    });
    expect(sessionActor.getSnapshot().matches({ active: "running" })).toBe(true);
    expect(sessionActor.getSnapshot().context.activeTurn.turnId).toBe("turn");
    expect(sessionActor.getSnapshot().context.connection.statusText).toBe("Turn running...");
  });

  it.each([false, true])("canonicalizes optimistic input before a late start ACK (web: %s)", async (web) => {
    const accepted = deferred<EffectOutcome<{ turnId: string }>>();
    const { host, startTurn, sessionActor } = createHost();
    startTurn.mockReturnValue(accepted.promise);
    const pending = web ? queuePendingWebSubmission(sessionActor, null) : null;
    const submitting = claimedCommand(host).sendTurnText(
      pending
        ? {
            ...webSubmissionRequest(pending),
            preparedInput: {
              text: pending.text,
              input: [
                ...textInput(pending.text),
                {
                  type: "additionalContext",
                  key: "codex_panel_web_context",
                  kind: "untrusted",
                  value: "Web page context for the current user input:\nSource: https://example.com/\n\nReadable article",
                },
              ],
            },
          }
        : { preparedInput: preparedText("hello") },
    );
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalledOnce());
    const clientId = startTurn.mock.calls[0]?.[0].clientUserMessageId;
    expect(clientId).toMatch(/^local-user-/);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      expect.objectContaining(pending ? { id: pending.id, clientId, text: pending.text } : { id: clientId, text: "hello" }),
    ]);
    if (!web) sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    const canonicalUser = userDialogueFixture("server-prompt", "Server prompt", { clientId, turnId: "turn" });
    sessionActor.send({ type: "thread-stream.user-message-observed", item: canonicalUser });
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      {
        ...canonicalUser,
        ...(web ? { contextAttachments: [{ label: "Web page", detail: "https://example.com/" }] } : {}),
      },
    ]);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    sessionActor.send({
      type: "turn.completed",
      turnId: "turn",
      outcome: "completed",
      turnItems: [
        {
          ...canonicalUser,
          ...(web ? { contextAttachments: [{ label: "Web page", detail: "https://example.com/" }] } : {}),
        },
      ],
    });
    accepted.resolve(completed({ turnId: "turn" }));
    await expect(submitting).resolves.toBe(true);
    expect(sessionActor.getSnapshot().hasTag("turn-busy")).toBe(false);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      expect.objectContaining({
        id: "server-prompt",
        clientId,
        text: "Server prompt",
        ...(web ? { contextAttachments: [{ label: "Web page", detail: "https://example.com/" }] } : {}),
      }),
    ]);
  });

  it("keeps a pending web submission visible through internal thread creation and settings", async () => {
    const settings = deferred<boolean>();
    const { host, startTurn, sessionActor } = createHost({ applyPendingThreadSettings: vi.fn(() => settings.promise) });
    const pending = queuePendingWebSubmission(sessionActor, null);
    const commands = claimedCommand(host);

    const submitting = commands.sendTurnText(webSubmissionRequest(pending));
    await vi.waitFor(() => expect(host.applyPendingThreadSettings).toHaveBeenCalledOnce());

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
    expect(sessionActor.getSnapshot().context.pendingSubmission).toMatchObject({
      context: { id: pending.id, targetThreadId: "thread" },
      value: "committed",
    });
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);

    settings.resolve(true);
    await expect(submitting).resolves.toBe(true);

    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(sessionStreamItems(sessionActor.getSnapshot())[0]).toMatchObject({
      id: pending.id,
      clientId: startTurn.mock.calls[0]?.[0].clientUserMessageId,
    });
  });

  it("commits a pending web import before thread creation and ignores cancellation during the RPC", async () => {
    const threadStarting = deferred<void>();
    const { host, startTurn, sessionActor } = createHost();
    host.startThread = vi.fn().mockImplementation(async () => {
      await threadStarting.promise;
      resumeThread(sessionActor, true);
      return { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
    });
    const pending = queuePendingWebSubmission(sessionActor, null);
    const commands = claimedCommand(host);

    const submitting = commands.sendTurnText(webSubmissionRequest(pending));
    await vi.waitFor(() => expect(host.startThread).toHaveBeenCalledOnce());

    expect(sessionActor.getSnapshot().context.pendingSubmission?.value).toBe("committed");
    sessionActor.send({ type: "web-submission.cancelled", submissionId: pending.id });
    expect(sessionActor.getSnapshot().context.pendingSubmission?.value).toBe("committed");

    threadStarting.resolve(undefined);
    await expect(submitting).resolves.toBe(true);
    expect(startTurn).toHaveBeenCalledOnce();
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
  });

  it("cleans up a committed web import when pending runtime settings fail", async () => {
    const { host, startTurn, sessionActor } = createHost({ applyPendingThreadSettings: vi.fn().mockResolvedValue(false) });
    resumeThread(sessionActor);
    const pending = queuePendingWebSubmission(sessionActor, "thread");
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText(webSubmissionRequest(pending))).resolves.toBe(false);

    expect(startTurn).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
  });

  it("moves a pending web import into the steer queue before the RPC settles", async () => {
    const steering = deferred<EffectOutcome<void>>();
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    steerTurn.mockImplementation(() => steering.promise);
    const pending = queuePendingWebSubmission(sessionActor, "thread");
    const commands = claimedCommand(host);

    const submitting = commands.sendTurnText(webSubmissionRequest(pending));
    await vi.waitFor(() => expect(steerTurn).toHaveBeenCalledOnce());

    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([
      expect.objectContaining({ id: pending.id, clientId: expect.stringMatching(/^local-steer-/), turnId: "turn" }),
    ]);
    sessionActor.send({ type: "web-submission.cancelled", submissionId: pending.id });
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toHaveLength(1);

    steering.resolve(completed(undefined));
    await expect(submitting).resolves.toBe(true);
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers[0]).toMatchObject({ id: pending.id, turnId: "turn" });
  });

  it("cleans up a committed pending web steer when the RPC fails", async () => {
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    steerTurn.mockResolvedValue(notStarted());
    const pending = queuePendingWebSubmission(sessionActor, "thread");
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText(webSubmissionRequest(pending))).resolves.toBe(false);

    expect(steerTurn).toHaveBeenCalledOnce();
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([]);
  });

  it.each(["client unavailable", "request rejected"] as const)(
    "removes the optimistic web prompt after a failed start (%s)",
    async (failure) => {
      const { host, startTurn, sessionActor } = createHost();
      resumeThread(sessionActor);
      const reply = deferred<EffectOutcome<{ turnId: string }>>();
      startTurn.mockReturnValue(reply.promise);
      const pending = queuePendingWebSubmission(sessionActor, "thread");
      const sending = claimedCommand(host).sendTurnText(webSubmissionRequest(pending));
      await vi.waitFor(() => expect(startTurn).toHaveBeenCalledOnce());
      expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([expect.objectContaining({ id: pending.id, text: pending.text })]);

      if (failure === "request rejected") reply.reject(new Error("offline"));
      else reply.resolve(notStarted());

      await expect(sending).resolves.toBe(false);
      expect(vi.mocked(host.addSystemMessage).mock.calls).toEqual(failure === "request rejected" ? [["offline"]] : []);
      expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
      expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    },
  );

  it("preserves a turn that starts on the same thread while settings are pending", async () => {
    const settings = deferred<boolean>();
    const { host, startTurn, sessionActor } = createHost({ applyPendingThreadSettings: vi.fn(() => settings.promise) });
    resumeThread(sessionActor);
    const sending = claimedCommand(host).sendTurnText({ preparedInput: preparedText("first") });
    await vi.waitFor(() => expect(host.applyPendingThreadSettings).toHaveBeenCalledOnce());
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "other-turn" });
    settings.resolve(true);
    await expect(sending).resolves.toBe(false);
    expect(startTurn).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.activeTurn.turnId).toBe("other-turn");
  });

  it("suppresses a failed start when its rollback notifies a subscriber that navigates", async () => {
    const reply = deferred<EffectOutcome<{ turnId: string }>>();
    const { host, startTurn, sessionActor } = createHost();
    resumeThread(sessionActor);
    startTurn.mockReturnValue(reply.promise);
    const sending = claimedCommand(host).sendTurnText({ preparedInput: preparedText("first") });
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalledOnce());
    const subscription = sessionActor.subscribe((snapshot) => {
      if (snapshot.hasTag("turn-busy")) return;
      subscription.unsubscribe();
      sessionActor.send({ type: "active-thread.cleared" });
      resumeThread(sessionActor);
    });
    reply.reject(new Error("old failure"));
    await expect(sending).resolves.toBe(false);
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not send fetched web context to a thread selected while settings are pending", async () => {
    const settings = deferred<boolean>();
    const { host, startTurn, sessionActor } = createHost({ applyPendingThreadSettings: vi.fn(() => settings.promise) });
    resumeThread(sessionActor);
    const pending = queuePendingWebSubmission(sessionActor, "thread");
    const commands = claimedCommand(host);

    const submitting = commands.sendTurnText(webSubmissionRequest(pending));
    await vi.waitFor(() => expect(host.applyPendingThreadSettings).toHaveBeenCalledOnce());
    sessionActor.send({ type: "active-thread.cleared" });
    resumeThread(sessionActor, undefined, "other-thread");
    settings.resolve(true);

    await expect(submitting).resolves.toBe(false);
    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not report a sent turn after thread creation loses its panel target", async () => {
    const { host, startTurn } = createHost({
      startThread: vi.fn().mockResolvedValue(null),
    });
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("hello") })).resolves.toBe(false);

    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("keeps the new draft and suppresses stale turn-start errors after navigation", async () => {
    const accepted = deferred<EffectOutcome<{ turnId: string }>>();
    const { host, startTurn, sessionActor } = createHost();
    resumeThread(sessionActor);
    const { input } = createInput({ sessionActor });
    input.setDraft("first message");
    const claim = await input.claimSubmission();
    if (!claim) throw new Error("Expected a submission claim");
    startTurn.mockReturnValue(accepted.promise);
    const submitting = claimedCommand(host).sendTurnText({ preparedInput: preparedText(claim.text), submissionClaim: claim });
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalledOnce());
    resumeThread(sessionActor, false, "other");
    input.setDraft("other draft");
    accepted.reject(new Error("offline"));

    await expect(submitting).resolves.toBe(false);
    expect(input.draft).toBe("other draft");
    expect(input.isSubmissionPreparing()).toBe(false);
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("steers a running turn instead of starting another turn", async () => {
    const { host, startTurn, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    const { input } = createInput({ sessionActor });
    input.setDraft("follow up");
    const claim = await input.claimSubmission();
    if (!claim) throw new Error("Expected a submission claim");
    expect(input.draft).toBe("");
    const commands = claimedCommand(host);

    await commands.sendTurnText({ preparedInput: preparedText("follow up"), submissionClaim: claim });

    expect(steerTurn).toHaveBeenCalledWith({
      threadId: "thread",
      turnId: "turn",
      input: textInput("follow up"),
      clientUserMessageId: expect.any(String),
    });
    expect(input.isSubmissionPreparing()).toBe(false);
    expect(input.draft).toBe("");
    expect(startTurn).not.toHaveBeenCalled();
    expect(host.setStatus).toHaveBeenCalledWith("Steered current turn.");
    const localSteerId = steerTurn.mock.calls[0]?.[0].clientUserMessageId;
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([
      expect.objectContaining({ id: localSteerId, clientId: localSteerId, text: "follow up", turnId: "turn" }),
    ]);
  });

  it("commits a successful pending web steer when its user message arrives before the RPC settles", async () => {
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    const pending = queuePendingWebSubmission(sessionActor, "thread");
    const steering = deferred<EffectOutcome<void>>();
    steerTurn.mockImplementation(() => steering.promise);
    const commands = claimedCommand(host);
    const input = [
      { type: "text" as const, text: pending.text },
      {
        type: "additionalContext" as const,
        key: "codex_panel_web_context",
        kind: "untrusted" as const,
        value: "Web page context for the current user input:\nSource: https://example.com/\n\nReadable article",
      },
    ];

    const submitting = commands.sendTurnText({ preparedInput: { text: pending.text, input: input }, pendingSubmissionId: pending.id });
    await vi.waitFor(() => expect(steerTurn).toHaveBeenCalledOnce());
    const clientId = steerTurn.mock.calls[0]?.[0].clientUserMessageId;
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([
      expect.objectContaining({ id: pending.id, clientId, text: pending.text }),
    ]);
    sessionActor.send({
      type: "thread-stream.user-message-observed",
      item: userDialogueFixture("server-user", pending.text, { copyText: pending.text, turnId: "turn", clientId }),
    });
    steering.resolve(completed(undefined));

    await expect(submitting).resolves.toBe(true);
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([
      expect.objectContaining({
        id: "server-user",
        clientId,
        contextAttachments: [{ label: "Web page", detail: "https://example.com/" }],
      }),
    ]);
  });

  it.each([
    ["reply-first", "completed"],
    ["notification-first", "completed"],
    ["reply-first", "delivery-unknown"],
    ["notification-first", "delivery-unknown"],
  ] as const)("commits one observed steer (%s, %s)", async (order, outcome) => {
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    const reply = deferred<Awaited<ReturnType<typeof host.turnPort.steerTurn>>>();
    steerTurn.mockReturnValue(reply.promise);
    const sending = claimedCommand(host).sendTurnText({ preparedInput: preparedText("follow up") });
    await vi.waitFor(() => expect(steerTurn).toHaveBeenCalledOnce());
    const clientId = steerTurn.mock.calls[0]?.[0].clientUserMessageId;
    const observe = () =>
      sessionActor.send({
        type: "thread-stream.user-message-observed",
        item: userDialogueFixture("server-user", "follow up", { clientId, turnId: "turn" }),
      });
    if (order === "notification-first") observe();
    reply.resolve(outcome === "completed" ? completed(undefined) : { kind: outcome });
    await expect(sending).resolves.toBe(true);
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers.map((item) => item.clientId)).toEqual(
      order === "reply-first" ? [clientId] : [],
    );
    observe();
    observe();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([]);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([expect.objectContaining({ id: "server-user", clientId })]);
  });

  it("removes and reports a steer explicitly rejected by app-server", async () => {
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    steerTurn.mockResolvedValue({ kind: "failed", error: new Error("cannot steer this turn") });
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("follow up") })).resolves.toBe(false);

    expect(sessionActor.getSnapshot().context.threadStream.pendingSteers).toEqual([]);
    expect(host.addSystemMessage).toHaveBeenCalledWith("cannot steer this turn");
  });

  it.each(["failed", "not-started"] as const)("discards a %s steer reply after the panel closes", async (kind) => {
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    const pending = queuePendingWebSubmission(sessionActor, "thread");
    const reply = deferred<Awaited<ReturnType<typeof host.turnPort.steerTurn>>>();
    steerTurn.mockReturnValue(reply.promise);
    const submitting = claimedCommand(host).sendTurnText(webSubmissionRequest(pending));
    await vi.waitFor(() => expect(steerTurn).toHaveBeenCalledOnce());
    sessionActor.stop();
    const send = vi.spyOn(sessionActor, "send");
    reply.resolve(kind === "failed" ? { kind, error: new Error("steer rejected") } : { kind });
    await expect(submitting).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not publish a steer rejection into a newly selected thread", async () => {
    const { host, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor, undefined, "first");
    sessionActor.send({ type: "turn.started", threadId: "first", turnId: "turn" });
    steerTurn.mockImplementation(async () => {
      resumeThread(sessionActor, undefined, "second");
      return { kind: "failed", error: new Error("first thread rejected the steer") };
    });
    const commands = claimedCommand(host);

    await expect(commands.sendTurnText({ preparedInput: preparedText("follow up") })).resolves.toBe(false);

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("second");
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it.each(["accepted", "rejected"] as const)("does not publish an old %s steer into the next turn of the same thread", async (result) => {
    const { host, sessionActor, steerTurn } = createHost();
    const steering = deferred<Awaited<ReturnType<typeof host.turnPort.steerTurn>>>();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "first-turn" });
    steerTurn.mockImplementation(() => steering.promise);
    const submitting = claimedCommand(host).sendTurnText({ preparedInput: preparedText("follow up") });
    await vi.waitFor(() => expect(steerTurn).toHaveBeenCalledOnce());
    sessionActor.send({ type: "turn.completed", turnId: "first-turn", outcome: "completed", turnItems: [] });
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "next-turn" });
    const nextTurn = sessionActor.getSnapshot().context.activeTurn;
    vi.mocked(host.setStatus).mockClear();

    steering.resolve(result === "accepted" ? completed(undefined) : { kind: "failed", error: new Error("old steer rejected") });

    await expect(submitting).resolves.toBe(result === "accepted");
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
    expect(sessionActor.getSnapshot().context.activeTurn).toEqual(nextTurn);
    expect(host.setStatus).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("reports busy turns that cannot be steered", async () => {
    const { host, startTurn, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    const item = localUserDialogueItemFromInput({ id: "local-user", text: "pending", codexInput: textInput("pending") });
    sessionActor.send({
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision },
      item,
    });
    const commands = claimedCommand(host);

    await commands.sendTurnText({ preparedInput: preparedText("follow up") });

    expect(host.addSystemMessage).toHaveBeenCalledWith("Current turn is not steerable yet.");
    expect(steerTurn).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("lets a new target submit while the previous target is still connecting", async () => {
    const connecting = deferred<boolean>();
    const { host, startTurn, sessionActor } = createHost({
      ensureConnected: vi
        .fn()
        .mockImplementationOnce(() => connecting.promise)
        .mockResolvedValue(true),
    });
    resumeThread(sessionActor, false, "first");
    const commands = claimedCommand(host);
    const first = commands.sendTurnText({ preparedInput: preparedText("first") });
    resumeThread(sessionActor, false, "second");
    await expect(commands.sendTurnText({ preparedInput: preparedText("second") })).resolves.toBe(true);
    connecting.resolve(true);
    await expect(first).resolves.toBe(false);
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId: "second", input: textInput("second") }));
  });

  it("keeps local user ids distinct when submissions share the same timestamp", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1234);
    try {
      const first = createHost();
      const second = createHost();
      for (const host of [first.host, second.host]) {
        resumeThread(host.sessionActor);
      }

      await claimedCommand(first.host).sendTurnText({ preparedInput: preparedText("first") });
      await claimedCommand(second.host).sendTurnText({ preparedInput: preparedText("second") });

      const firstId = first.startTurn.mock.calls[0]?.[0].clientUserMessageId;
      const secondId = second.startTurn.mock.calls[0]?.[0].clientUserMessageId;
      expect(firstId).toEqual(expect.any(String));
      expect(secondId).toEqual(expect.any(String));
      expect(firstId).not.toBe(secondId);
    } finally {
      now.mockRestore();
    }
  });

  it("does not append stale steer dialogues after the active turn changes", async () => {
    const { host, startTurn, sessionActor, steerTurn } = createHost();
    resumeThread(sessionActor);
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    steerTurn.mockImplementation(async () => {
      sessionActor.send({ type: "active-thread.cleared" });
      return completed(undefined);
    });
    const commands = claimedCommand(host);

    await commands.sendTurnText({ preparedInput: preparedText("follow up") });

    expect(startTurn).not.toHaveBeenCalled();
    expect(host.setStatus).not.toHaveBeenCalled();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
  });
});

describe("deferred fork submission", () => {
  function setup(archiveSourceOnSend = true) {
    const { host, sessionActor, startTurn } = createHost();
    const publication = { attach: vi.fn(), finish: vi.fn() };
    const archiveSource = vi.fn().mockResolvedValue(true);
    const latestTurnId = vi.fn().mockResolvedValue("source-last");
    const notify = vi.fn();
    const forkThread = vi.fn().mockResolvedValue(completed(threadActivationFixture(thread("forked"), { canAcceptDirectInput: true })));
    const recordStartedThread = vi.fn();
    const startThread = vi.fn();
    const hydrateCreatedFork = vi.fn().mockResolvedValue(undefined);
    const onThreadActivated = vi.fn();
    const starter = createThreadStartCommand({
      withThreadActivation: async (operation) => operation(),
      sessionActor,
      effects: { forkSideChat: vi.fn(), startThread, forkThread },
      recordStartedThread,
      hydrateCreatedFork,
      onThreadActivated,
      runtimeSnapshotForState: (state) =>
        runtimeSettingsForSession(state, {
          runtimeConfigSnapshot: () => null,
          modelsSnapshot: () => [],
        }),
    });
    host.startThread = starter;
    host.forkReplacement = { beginPublication: () => publication, latestTurnId, archiveSource, notify };
    sessionActor.send({
      type: "panel.fork-draft-applied",
      preparation: {
        draft: {
          kind: "persistent",
          sourceThreadId: "source",
          initialPrompt: "edited prompt",
          boundary: { kind: "before-turn", turnId: "source-last" },
          ...(archiveSourceOnSend
            ? { replacement: { sourceThreadId: "source", sourceLatestTurnId: "source-last", saveMarkdown: false } }
            : {}),
        },
        runtime: sessionActor.getSnapshot().context.runtime,
        display: { items: [], turnDiffs: new Map() },
      },
    });
    const command = claimedCommand(host);
    return {
      hydrateCreatedFork,
      onThreadActivated,
      recordStartedThread,
      command,
      host,
      sessionActor,
      startTurn,
      forkThread,
      startThread,
      archiveSource,
      latestTurnId,
      publication,
      notify,
    };
  }

  it("creates only on send and archives the source only after the first turn is accepted", async () => {
    const test = setup();
    const pending = deferred<EffectOutcome<{ turnId: string }>>();
    test.startTurn.mockReturnValue(pending.promise);
    expect(test.forkThread).not.toHaveBeenCalled();
    const sending = test.command.sendTurnText({ preparedInput: preparedText("edited prompt") });
    await vi.waitFor(() => expect(test.startTurn).toHaveBeenCalledOnce());
    expect(test.forkThread).toHaveBeenCalledExactlyOnceWith(
      "source",
      expect.objectContaining({
        position: { kind: "before-turn", turnId: "source-last" },
        deferGoalContinuation: true,
      }),
    );
    expect(test.publication.attach).toHaveBeenCalledExactlyOnceWith({ ...thread("forked"), preview: "edited prompt" });
    expect(test.recordStartedThread).not.toHaveBeenCalled();
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(activeThreadId(test.sessionActor.getSnapshot())).toBe("forked");
    pending.resolve(completed({ turnId: "first" }));
    await expect(sending).resolves.toBe(true);
    expect(test.archiveSource).toHaveBeenCalledExactlyOnceWith("source", false);
    expect(test.publication.finish).toHaveBeenLastCalledWith(true);
  });

  it("allows steering an accepted fork while source archival is still pending", async () => {
    const test = setup();
    const archive = deferred<boolean>();
    test.archiveSource.mockReturnValue(archive.promise);
    await expect(test.command.sendTurnText({ preparedInput: preparedText("edited prompt") })).resolves.toBe(true);
    expect(test.publication.finish).not.toHaveBeenCalled();
    await expect(test.command.sendTurnText({ preparedInput: preparedText("one more detail") })).resolves.toBe(true);
    expect(test.host.turnPort.steerTurn).toHaveBeenCalledOnce();
    archive.resolve(true);
    await vi.waitFor(() => expect(test.publication.finish).toHaveBeenCalledExactlyOnceWith(true));
  });

  it.each(["unrelated", "forked"])("does not acquire a newly selected %s target during creation handoff", async (selected) => {
    const test = setup();
    test.onThreadActivated.mockImplementation(() => {
      resumeThread(test.sessionActor, undefined, "unrelated");
      if (selected === "forked") resumeThread(test.sessionActor, undefined, "forked");
    });
    await expect(test.command.sendTurnText({ preparedInput: preparedText("edited prompt") })).resolves.toBe(false);
    expect(test.host.applyPendingThreadSettings).not.toHaveBeenCalled();
    expect(test.startTurn).not.toHaveBeenCalled();
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(test.publication.finish).toHaveBeenLastCalledWith(false);
  });

  it("does not send into a panel selected while the created fork history loads", async () => {
    const test = setup();
    const history = deferred<void>();
    test.hydrateCreatedFork.mockReturnValue(history.promise);
    const sending = test.command.sendTurnText({ preparedInput: preparedText("edited prompt") });
    await vi.waitFor(() => expect(test.hydrateCreatedFork).toHaveBeenCalledOnce());
    resumeThread(test.sessionActor, undefined, "unrelated");
    history.resolve();
    await expect(sending).resolves.toBe(false);
    expect(activeThreadId(test.sessionActor.getSnapshot())).toBe("unrelated");
    expect(test.startTurn).not.toHaveBeenCalled();
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(test.publication.finish).toHaveBeenLastCalledWith(false);
  });

  it("reuses the created fork across failed first-turn attempts and archives only on acceptance", async () => {
    const failure = fc.record({ rejected: fc.boolean(), web: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(failure, { minLength: 1, maxLength: 5 }), async (failures) => {
        const test = setup();
        const begin = vi.spyOn(test.host.forkReplacement, "beginPublication");
        try {
          for (const { rejected, web } of failures) {
            if (rejected) test.startTurn.mockRejectedValueOnce(new Error("turn rejected"));
            else test.startTurn.mockResolvedValueOnce(notStarted());
            const request = web
              ? webSubmissionRequest(queuePendingWebSubmission(test.sessionActor, activeThreadId(test.sessionActor.getSnapshot())))
              : { preparedInput: preparedText("edited prompt") };
            await expect(test.command.sendTurnText(request)).resolves.toBe(false);
            expect(activeThreadId(test.sessionActor.getSnapshot())).toBe("forked");
            expect(test.sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
            expect(test.archiveSource).not.toHaveBeenCalled();
            expect(test.publication.finish).toHaveBeenLastCalledWith(false);
          }
          await expect(test.command.sendTurnText({ preparedInput: preparedText("edited prompt") })).resolves.toBe(true);
          expect(test.forkThread).toHaveBeenCalledOnce();
          expect(test.startTurn).toHaveBeenCalledTimes(failures.length + 1);
          for (let attempt = 1; attempt <= failures.length + 1; attempt++) {
            expect(test.startTurn).toHaveBeenNthCalledWith(attempt, expect.objectContaining({ threadId: "forked" }));
          }
          expect(begin.mock.calls).toEqual([["source", "create"], ...failures.map(() => ["source", "retry"])]);
          expect(test.archiveSource).toHaveBeenCalledExactlyOnceWith("source", false);
        } finally {
          test.sessionActor.stop();
        }
      }),
    );
  });

  it("retains the draft when fork creation is rejected", async () => {
    const test = setup();
    const { input } = createInput({ sessionActor: test.sessionActor });
    const claim = await input.claimSubmission();
    if (!claim) throw new Error("Expected a submission claim");
    expect(input.draft).toBe("");
    test.forkThread.mockRejectedValueOnce(new Error("source boundary unavailable"));
    await expect(test.command.sendTurnText({ preparedInput: preparedText("edited prompt"), submissionClaim: claim })).resolves.toBe(false);
    expect(test.sessionActor.getSnapshot().matches("fork-draft")).toBe(true);
    expect(test.sessionActor.getSnapshot().context.composer.draft).toBe("edited prompt");
    expect(input.isSubmissionPreparing()).toBe(false);
    expect(test.startTurn).not.toHaveBeenCalled();
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(test.publication.finish).toHaveBeenLastCalledWith(false);
  });

  it("settles replacement intent when acceptance arrives after disconnection", async () => {
    const test = setup();
    const pending = deferred<EffectOutcome<{ turnId: string }>>();
    test.startTurn.mockReturnValue(pending.promise);
    const sending = test.command.sendTurnText({ preparedInput: preparedText("edited prompt") });
    await vi.waitFor(() => expect(test.startTurn).toHaveBeenCalledOnce());
    test.sessionActor.send({ type: "connection.scoped-cleared" });
    expect(test.sessionActor.getSnapshot().matches("awaiting-resume")).toBe(true);
    pending.resolve(completed({ turnId: "first" }));
    await expect(sending).resolves.toBe(true);
    expect(test.archiveSource).toHaveBeenCalledOnce();
    resumeThread(test.sessionActor, undefined, "forked");
    test.startTurn.mockResolvedValue(completed({ turnId: "second" }));
    await expect(test.command.sendTurnText({ preparedInput: preparedText("next message") })).resolves.toBe(true);
    expect(test.archiveSource).toHaveBeenCalledOnce();
  });

  it("keeps ordinary forks outside replacement publication", async () => {
    const test = setup(false);
    const beginPublication = vi.spyOn(test.host.forkReplacement, "beginPublication");
    await expect(test.command.sendTurnText({ preparedInput: preparedText("new branch") })).resolves.toBe(true);
    expect(test.recordStartedThread).toHaveBeenCalledExactlyOnceWith({ ...thread("forked"), preview: "new branch" });
    expect(beginPublication).not.toHaveBeenCalled();
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(test.sessionActor.getSnapshot().context.threadStream.hasPriorTurns).toBe(true);
  });

  it("discards replacement intent when returning to the source without creating the fork", async () => {
    const test = setup();
    resumeThread(test.sessionActor, undefined, "source");
    await expect(test.command.sendTurnText({ preparedInput: preparedText("continue source") })).resolves.toBe(true);
    expect(test.forkThread).not.toHaveBeenCalled();
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(test.startTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: "source" }));
  });

  it("does not archive a source that has advanced while the draft was open", async () => {
    const test = setup();
    test.latestTurnId.mockResolvedValue("newer-turn");
    await expect(test.command.sendTurnText({ preparedInput: preparedText("edited prompt") })).resolves.toBe(true);
    expect(test.archiveSource).not.toHaveBeenCalled();
    expect(test.notify).toHaveBeenCalledWith(expect.stringContaining("source changed"));
    expect(test.publication.finish).toHaveBeenLastCalledWith(false);
  });

  it("keeps a successful first turn successful when archiving fails", async () => {
    const test = setup();
    test.archiveSource.mockRejectedValue(new Error("archive unavailable"));
    await expect(test.command.sendTurnText({ preparedInput: preparedText("edited prompt") })).resolves.toBe(true);
    expect(test.notify).toHaveBeenCalledWith(expect.stringContaining("archive unavailable"));
    expect(test.publication.finish).toHaveBeenLastCalledWith(false);
  });
});

function queuePendingWebSubmission(sessionActor: ChatSessionActor, targetThreadId: string | null) {
  const submission = pendingWebSubmissionFixture(targetThreadId);
  sessionActor.send({ type: "web-submission.pending", submission });
  return submission.item;
}
