import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../../../src/app-server/connection/client";
import type { Thread } from "../../../../../src/domain/threads/model";
import { createThreadReferenceResolver } from "../../../../../src/features/chat/app-server/adapters/thread-reference-resolver";
import { createChatInboundHandler } from "../../../../../src/features/chat/app-server/inbound/handler";
import type { ComposerAttachment } from "../../../../../src/features/chat/application/composer/attachments";
import type { ComposerInputOptions } from "../../../../../src/features/chat/application/composer/input";
import type { PreparedInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { submitComposer } from "../../../../../src/features/chat/application/submission/composer-submit-command";
import { createGoalCommands } from "../../../../../src/features/chat/application/threads/goal-commands";
import { createThreadStartCommand } from "../../../../../src/features/chat/application/threads/thread-start-command";
import { canSwitchToThread } from "../../../../../src/features/chat/application/threads/thread-switching";
import { appServerTurnFixture } from "../../../../support/app-server-records";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { createThreadActivationFixture } from "../../support/activation";
import { openSideChatFixture, resumedThreadFixture } from "../../support/activation-event";
import {
  attachmentFixture,
  attachmentSaveResult,
  contextProvider,
  createInput,
  noteProvider,
  sharedResourcesFixture,
} from "../../support/composer-input-fixture";
import { sessionFixture } from "../../support/state";
import { threadActivationFixture } from "../../support/thread-activation";
import { sessionStreamItems } from "../../support/thread-stream";
import { pendingWebSubmissionFixture } from "../../support/web-submission";
import { runtimeCommandsFixture, settingsPortFixture } from "../runtime/settings-commands.fixture";
import { panelSlashHost } from "../slash-commands/panel-host.test-support";
import { submissionFixture } from "./submission.test-support";

function thread(id: string): Thread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
  });
}

function createHost(draft: string, options: { subagent?: boolean; input?: Partial<ComposerInputOptions> } = {}) {
  const sessionActor =
    options.input?.sessionActor ??
    createChatSessionActor(
      options.subagent
        ? sessionFixture({
            activeThread: { id: "child", provenance: { kind: "subagent", parentThreadId: "parent" } },
          })
        : sessionFixture(),
    );
  const fixture = createInput({ ...options.input, sessionActor });
  fixture.input.setDraft(draft);
  // Double the external effects, keeping input consumption and turn settlement real.
  const { host: turn, startTurn, interruptTurn } = submissionFixture({ sessionActor });
  const showLatest = vi.fn();
  const ensureConnected = vi.fn().mockResolvedValue(true);
  const status = { setStatus: vi.fn(), addSystemMessage: vi.fn() };
  const slashHost = panelSlashHost(sessionActor, { addSystemMessage: status.addSystemMessage });
  const starter = createThreadStartCommand({
    sessionActor,
    withThreadActivation: async (operation) => operation(),
    onThreadActivated: vi.fn(),
    hydrateCreatedFork: vi.fn().mockResolvedValue(undefined),
    runtimeSnapshotForState: (state) => runtimeSettingsForSession(state, sharedResourcesFixture()),
    recordStartedThread: vi.fn(),
    effects: {
      forkSideChat: vi.fn(),
      forkThread: vi.fn(),
      startThread: vi.fn().mockResolvedValue({ kind: "completed", value: threadActivationFixture(thread("thread")) }),
    },
  });
  const ensureRestoredThreadLoaded = vi.fn().mockResolvedValue(true);
  const host = {
    ...turn,
    resolveFileReference: options.input?.noteCandidateProvider?.resolveFileReference ?? (() => null),
    composer: fixture.input,
    ...slashHost,
    connectionAvailable: () => true,
    ensureConnected,
    startThread: starter,
    ...status,
    showLatest,
    ensureRestoredThreadLoaded,
  };
  return { ...fixture, host, ensureConnected, interruptTurn, startTurn, showLatest, starter };
}

describe("submitComposer", () => {
  it.each(["regular", "side chat"])("routes /compact from a %s through thread commands before connecting", async (panel) => {
    const { host, input, sessionActor, ensureConnected } = createHost("");
    if (panel === "side chat") openSideChatFixture(sessionActor, "thread");
    else resumeActiveThread(sessionActor, "thread");
    host.connectionAvailable = () => false;
    ensureConnected.mockResolvedValue(false);
    input.setDraft("/compact");

    await submitComposer(host);

    expect(host.threadCommands.compactThread).toHaveBeenCalledExactlyOnceWith("thread");
    expect(ensureConnected).not.toHaveBeenCalled();
    expect(input.draft).toBe("");
  });

  it.each(["help", "doctor", "reconnect", "clear", "resume"] as const)(
    "executes /%s without first restoring an unavailable saved thread",
    async (command) => {
      const draft = command === "resume" ? "/resume Other" : `/${command}`;
      const { host, input } = createHost(draft);
      host.connectionAvailable = () => command === "resume";
      host.listedThreads = () => [panelThreadFixture({ id: "other", name: "Other" })];
      host.sessionActor.send({ type: "panel.restored-thread-applied", threadId: "unavailable", fallbackTitle: "Old thread" });
      input.setDraft(draft);
      const { commands: activation, resumeThread: loadSavedThread } = createThreadActivationFixture({ sessionActor: host.sessionActor });
      const ensureConnected = host.ensureConnected.mockResolvedValue(command === "resume");
      host.ensureRestoredThreadLoaded.mockImplementation(() => activation.ensureRestoredThreadLoaded());
      vi.mocked(host.resumeThread).mockImplementation(async (id) => {
        input.setDraft("Next message");
        host.sessionActor.send(resumedThreadFixture(id));
      });
      vi.mocked(host.startNewThread).mockImplementation(async () => {
        input.setDraft("Next message");
        host.sessionActor.send({ type: "active-thread.cleared" });
      });
      await submitComposer(host);

      expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
      expect(input.draft).toBe(command === "clear" || command === "resume" ? "Next message" : "");
      expect(
        host.sessionActor
          .getSnapshot()
          .matches({ display: command === "clear" ? "empty" : command === "resume" ? "active" : "awaiting-resume" }),
      ).toBe(true);
      expect(loadSavedThread).not.toHaveBeenCalled();
      expect(ensureConnected).toHaveBeenCalledTimes(command === "resume" ? 1 : 0);
      expect(vi.mocked(host.resumeThread).mock.calls).toEqual(command === "resume" ? [["other"]] : []);
      expect(host.reconnect).toHaveBeenCalledTimes(command === "reconnect" ? 1 : 0);
      expect(host.startNewThread).toHaveBeenCalledTimes(command === "clear" ? 1 : 0);
      const expectedMessages = {
        help: [["Available slash commands", expect.any(Array)]],
        doctor: [["Connection diagnostics", expect.any(Array)]],
        reconnect: [],
        clear: [],
        resume: [],
      };
      expect(vi.mocked(host.addStructuredSystemMessage).mock.calls).toEqual(expectedMessages[command]);
    },
  );

  it("releases a web reservation when its first display fails and lets the composer submit again", async () => {
    const draft = "/web https://example.com read this";
    const { host, input, showLatest, sessionActor, startTurn } = createHost(draft);
    showLatest.mockImplementationOnce(() => {
      throw new Error("scroll failed");
    });
    await expect(submitComposer(host)).rejects.toThrow("scroll failed");
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(input.draft).toBe(draft);
    input.setDraft("retry");
    await submitComposer(host);
    expect(startTurn).toHaveBeenCalledOnce();
  });

  it("sends the claimed draft while the next draft is still saving an attachment", async () => {
    const restored = deferred<boolean>();
    const saved = deferred<ReturnType<typeof attachmentSaveResult>>();
    const { host, input, startTurn } = createHost("first message", { input: { attachmentHandler: { saveFiles: () => saved.promise } } });
    host.ensureRestoredThreadLoaded.mockImplementation(() => restored.promise);
    const submitting = submitComposer(host);
    expect(input.draft).toBe("");
    expect(host.sessionActor.getSnapshot().context.inputClaim).not.toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
    input.setDraft("next message");
    input.transferAttachments([new File(["later"], "diagram.png")]);
    restored.resolve(true);
    await submitting;
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ input: [{ type: "text", text: "first message" }] }));
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    const attachment = attachmentFixture("diagram");
    saved.resolve(attachmentSaveResult([attachment]));
    await vi.waitFor(() => expect(input.draft).toBe(`next message\n${attachment.marker}`));
    expect(input.captureInputSnapshot().attachments).toEqual([attachment]);
  });

  it("keeps the submitted draft when resume reveals a running read-only thread", async () => {
    const { host, input, sessionActor, interruptTurn, startTurn } = createHost("");
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "thread", fallbackTitle: null });
    input.setDraft("my follow-up");
    host.ensureRestoredThreadLoaded.mockImplementation(async () => {
      sessionActor.send(resumedThreadFixture("thread", { canAcceptDirectInput: false, activeTurnId: "running" }));
      return true;
    });

    await submitComposer(host);

    expect(interruptTurn).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
    expect(input.draft).toBe("my follow-up");
    expect(sessionActor.getSnapshot().context.activeTurn.turnId).toBe("running");
  });

  it.each([
    ["a web submission arrives", "first message"],
    ["the panel switches threads", "other draft"],
  ])("preserves the correct draft when %s during thread loading", async (event, expectedDraft) => {
    const restored = deferred<boolean>();
    const { host, input, startTurn, sessionActor } = createHost("first message");
    host.ensureRestoredThreadLoaded.mockImplementation(() => restored.promise);
    const submitting = submitComposer(host);
    expect(input.draft).toBe("");
    if (event === "a web submission arrives") {
      sessionActor.send({ type: "web-submission.pending", submission: pendingWebSubmissionFixture(null) });
    } else {
      resumeActiveThread(sessionActor, "other");
      input.setDraft("other draft");
    }
    restored.resolve(true);
    await submitting;
    expect(startTurn).not.toHaveBeenCalled();
    expect(input.draft).toBe(expectedDraft);
    expect(sessionActor.getSnapshot().context.inputClaim).toBeNull();
  });

  it("does not cancel or restore a committed web submission", async () => {
    const { host, input, startTurn, sessionActor } = createHost("");
    const pending = pendingWebSubmissionFixture(null);
    sessionActor.send({ type: "web-submission.pending", submission: pending });
    sessionActor.send({ type: "web-submission.committed", submissionId: pending.id });
    await submitComposer(host);
    expect(sessionActor.getSnapshot().context.pendingSubmission).toEqual({ ...pending, phase: "committed" });
    expect(input.draft).toBe("");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("blocks composer submission from subagent threads without losing the draft", async () => {
    const { host, input, startTurn } = createHost("hello", { subagent: true });
    await submitComposer(host);
    expect(startTurn).not.toHaveBeenCalled();
    expect(input.draft).toBe("hello");
    expect(host.addSystemMessage).toHaveBeenCalledWith("Messages are unavailable in agent threads. Start a new chat to continue.");
  });

  it("shows the latest messages while a plain submission awaits acknowledgement", async () => {
    const { host, input, startTurn, showLatest } = createHost("hello");
    const reply = deferred<{ kind: "completed"; value: { turnId: string } }>();
    startTurn.mockReturnValue(reply.promise);
    const sending = submitComposer(host);
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalled());
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ input: [{ type: "text", text: "hello" }] }));
    expect(showLatest).toHaveBeenCalledOnce();
    reply.resolve({ kind: "completed", value: { turnId: "turn" } });
    await sending;
    expect(input.draft).toBe("");
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
  });

  it.each(["before /status", "/status!", "/unknown"])("sends %s as text instead of executing a slash command", async (draft) => {
    const { host, startTurn } = createHost(draft);
    await submitComposer(host);
    expect(host.addStructuredSystemMessage).not.toHaveBeenCalled();
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ input: [{ type: "text", text: draft }] }));
  });

  it("accepts a slash command with surrounding composer whitespace", async () => {
    const { host, input, startTurn } = createHost("  /status  ");
    await submitComposer(host);
    expect(host.addStructuredSystemMessage).toHaveBeenCalledWith("Thread status", []);
    expect(startTurn).not.toHaveBeenCalled();
    expect(input.draft).toBe("");
  });

  it.each(["[[Alpha]]", "/plan [[Alpha]]"])("releases the claim and restores %s when input preparation fails", async (draft) => {
    const { host, input, startTurn } = createHost(draft, {
      input: {
        noteCandidateProvider: noteProvider({
          resolveFileReference: () => {
            throw new Error("note resolution failed");
          },
        }),
      },
    });
    await expect(submitComposer(host)).rejects.toThrow("note resolution failed");
    expect(input.draft).toBe(draft);
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("prepares /plan with claim-time context after connection and restores the draft on turn failure", async () => {
    let activeNote = { name: "Alpha", path: "notes/Alpha.md", linktext: "Alpha" };
    const { host, input, ensureConnected, startTurn } = createHost("/plan Summarize", {
      input: { referenceActiveNoteOnSend: () => true, contextReferenceProvider: contextProvider(() => ({ activeNote, selection: null })) },
    });
    const connection = deferred<boolean>();
    ensureConnected.mockImplementation(() => connection.promise);
    startTurn.mockRejectedValue(new Error("turn failed"));
    const sending = submitComposer(host);
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalled());
    activeNote = { name: "Beta", path: "notes/Beta.md", linktext: "Beta" };
    input.setDraft("Next message");
    connection.resolve(true);
    await sending;
    expect(startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        input: [
          { type: "text", text: "Summarize" },
          { type: "fileReference", name: "<active>", path: "notes/Alpha.md" },
          {
            type: "additionalContext",
            key: "codex_panel_obsidian_context",
            kind: "untrusted",
            value: "Obsidian references for the current user input:\n- <active> -> notes/Alpha.md",
          },
        ],
      }),
    );
    expect(input.draft).toBe("/plan Summarize\n\nNext message");
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(host.addSystemMessage).toHaveBeenCalledExactlyOnceWith("turn failed");
  });

  it("retries an unconfirmed Plan mode change before sending the accompanying message", async () => {
    const { host, input, sessionActor, startTurn } = createHost("");
    sessionActor.send(resumedThreadFixture("thread", { model: "gpt-5.5", collaborationMode: "default" }));
    const retry = deferred<{ kind: "accepted" }>();
    const updateThreadSettings = vi.fn().mockResolvedValueOnce({ kind: "unknown" }).mockReturnValueOnce(retry.promise);
    const settings = runtimeCommandsFixture(sessionActor, settingsPortFixture({ updateThreadSettings }), [], {}, [
      {},
      { collaborationMode: "plan" },
    ]);
    input.setDraft("/plan Summarize");
    const submitting = submitComposer({
      ...host,
      runtimeSettings: settings,
      applyPendingThreadSettings: settings.applyPendingThreadSettings,
    });

    await waitForAsyncWork(() => expect(updateThreadSettings).toHaveBeenCalledTimes(2));
    expect(startTurn).not.toHaveBeenCalled();
    retry.resolve({ kind: "accepted" });
    await submitting;

    expect(sessionActor.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: [{ type: "text", text: "Summarize" }] }));
    expect(input.draft).toBe("");
  });

  it("restores the original slash draft when prepared web input cannot start a turn", async () => {
    const { host, input, startTurn, sessionActor } = createHost("/web https://example.com [[Note]]");
    const prepared = [
      { type: "text" as const, text: "https://example.com/ [[Note]]" },
      { type: "additionalContext" as const, key: "codex_panel_web_context", kind: "untrusted" as const, value: "Readable article" },
      { type: "fileReference" as const, name: "Note", path: "Note.md" },
    ];
    vi.mocked(host.readWebUrl).mockResolvedValue({ text: "https://example.com/ [[Note]]", input: prepared });
    startTurn.mockResolvedValue({ kind: "not-started" });
    await submitComposer(host);
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ input: prepared }));
    expect(input.draft).toBe("/web https://example.com [[Note]]");
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
  });

  it("shows a pending web message during fetch and retains its identity through the turn", async () => {
    const { host, input, readWebUrl, fetch, startTurn, showLatest, sessionActor } = webFetchHost("/web https://example.com summarize");
    const submitting = submitComposer(host);
    await vi.waitFor(() => expect(readWebUrl).toHaveBeenCalledOnce());
    const pending = sessionActor.getSnapshot().context.pendingSubmission?.item;
    expect(pending).toMatchObject({
      kind: "dialogue",
      text: "https://example.com/ summarize",
      contextAttachments: [{ label: "Web page", detail: "https://example.com/" }],
      provenance: { source: "localUser", channel: "preflight" },
    });
    expect(showLatest).toHaveBeenCalledOnce();
    expect(startTurn).not.toHaveBeenCalled();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    fetch.resolve(webPage);
    await submitting;
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ input: webPage.input }));
    expect(sessionStreamItems(sessionActor.getSnapshot())).toContainEqual(
      expect.objectContaining({ id: pending?.id, text: "https://example.com/ summarize" }),
    );
    expect(input.draft).toBe("");
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
  });

  it.each(["success", "failure"])("restores a cancelled web draft once and ignores late fetch %s", async (outcome) => {
    const draft = "  /web https://example.com summarize  ";
    const { host, input, readWebUrl, startTurn, sessionActor, fetch } = webFetchHost(draft);
    const first = submitComposer(host);
    await vi.waitFor(() => expect(readWebUrl).toHaveBeenCalledOnce());
    const isCurrent = readWebUrl.mock.calls[0]?.[3];
    expect(isCurrent?.()).toBe(true);
    await submitComposer(host);
    expect(isCurrent?.()).toBe(false);
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(input.draft).toBe(draft);
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    if (outcome === "success") fetch.resolve(webPage);
    else fetch.reject(new Error("offline"));
    await first;
    expect(input.draft).toBe(draft);
    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it.each([true, false])("ignores late connection result %s after explicit web cancellation", async (connected) => {
    const draft = "/web https://example.com summarize";
    const { host, input, ensureConnected, sessionActor } = createHost(draft);
    const connecting = deferred<boolean>();
    ensureConnected.mockImplementation(() => connecting.promise);
    const first = submitComposer(host);
    await vi.waitFor(() => expect(sessionActor.getSnapshot().context.pendingSubmission).not.toBeNull());
    await submitComposer(host);
    expect(input.draft).toBe(draft);
    connecting.resolve(connected);
    await first;
    expect(host.readWebUrl).not.toHaveBeenCalled();
    expect(input.draft).toBe(draft);
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not create pending UI for a web URL containing credentials", async () => {
    const { host, input, readWebUrl, fetch, startTurn, sessionActor } = webFetchHost(
      "/web https://user:secret@example.com/article summarize",
    );
    const submitting = submitComposer(host);
    await vi.waitFor(() => expect(readWebUrl).toHaveBeenCalledOnce());
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    fetch.reject(new Error("Unsupported web URL"));
    await submitting;
    expect(startTurn).not.toHaveBeenCalled();
    expect(input.draft).toBe("/web https://user:secret@example.com/article summarize");
  });

  it.each(["success", "failure"])("does not publish or restore stale web fetch %s after changing threads", async (outcome) => {
    const { host, input, readWebUrl, startTurn, sessionActor, fetch } = webFetchHost("/web https://example.com summarize");
    const submitting = submitComposer(host);
    await vi.waitFor(() => expect(readWebUrl).toHaveBeenCalledOnce());
    resumeActiveThread(sessionActor, "other");
    input.setDraft("Other draft");
    if (outcome === "success") fetch.resolve(webPage);
    else fetch.reject(new Error("offline"));
    await submitting;
    expect(input.draft).toBe("Other draft");
    expect(startTurn).not.toHaveBeenCalled();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("recovers the exact web draft and attachments when work settles after the connection scope clears", async () => {
    const attachment = attachmentFixture("diagram");
    const prefix = "  /web https://example.com summarize  ";
    const { host, input, readWebUrl, fetch, startTurn, sessionActor, prepareInput } = webFetchHost(prefix, {
      input: { attachmentHandler: { saveFiles: async () => attachmentSaveResult([attachment]) } },
    });
    input.transferAttachments([new File(["image"], "diagram.png")]);
    await vi.waitFor(() => expect(sessionActor.getSnapshot().context.composer.attachmentSavePending).toBe(false));
    const original = `${prefix}\n![[Codex Attachments/diagram.png]]`;
    expect(input.draft).toBe(original);
    const submitting = submitComposer(host);
    await vi.waitFor(() => expect(readWebUrl).toHaveBeenCalledOnce());
    sessionActor.send({ type: "connection.scoped-cleared" });
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
    expect(input.draft).toBe("");
    input.setDraft("Next draft");
    fetch.resolve(webPage);
    await submitting;
    expect(input.draft).toBe(`${original}\n\nNext draft`);
    expect(input.captureInputSnapshot().attachments).toEqual([attachment]);
    expect(prepareInput(input.draft).input).toContainEqual({ type: "localImage", path: "Codex Attachments/diagram.png" });
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["/refer Missing Where is this?", "/refer Missing Where is this?"],
    ["/web", ""],
  ])("settles the draft after rejecting %s before preparing input", async (draft, expected) => {
    const { host, input, startTurn } = createHost(draft);

    await submitComposer(host);

    expect(input.draft).toBe(expected);
    expect(host.addSystemMessage).toHaveBeenCalledOnce();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("keeps the command editable if the connection disappears before dispatch", async () => {
    const draft = "/model example-model";
    const { host, input } = createHost(draft);
    host.connectionAvailable = () => false;

    await submitComposer(host);

    expect(host.runtimeSettings.requestModel).not.toHaveBeenCalled();
    expect(input.draft).toBe(draft);
  });

  it("reports the pending setting without promising to restore the consumed command", async () => {
    const { host, input, sessionActor, startTurn } = createHost("");
    resumeActiveThread(sessionActor, "thread");
    const messages: string[] = [];
    const port = settingsPortFixture({ updateThreadSettings: async () => ({ kind: "unknown" }) });
    host.runtimeSettings = runtimeCommandsFixture(sessionActor, port, messages);
    input.setDraft("/model example-model");

    await submitComposer(host);

    expect(input.draft).toBe("");
    expect(startTurn).not.toHaveBeenCalled();
    expect(messages).toEqual([expect.stringMatching(/retried before your next message/i)]);
    expect(messages[0]).not.toMatch(/draft/i);
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it.each(["/model example-model", "/web https://example.com summarize"])("restores %s when connection setup fails", async (draft) => {
    const { host, input, ensureConnected, sessionActor } = createHost(draft);
    ensureConnected.mockResolvedValue(false);
    await submitComposer(host);
    expect(host.readWebUrl).not.toHaveBeenCalled();
    expect(host.runtimeSettings.requestModel).not.toHaveBeenCalled();
    expect(input.draft).toBe(draft);
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionActor.getSnapshot().context.pendingSubmission).toBeNull();
  });

  it("does not execute an old slash intent after leaving and returning during connection", async () => {
    const { host, input, ensureConnected, sessionActor } = createHost("");
    const connection = deferred<boolean>();
    ensureConnected.mockImplementation(() => connection.promise);
    resumeActiveThread(sessionActor, "first");
    input.setDraft("/model example-model");
    const submitting = submitComposer(host);
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    resumeActiveThread(sessionActor, "other");
    resumeActiveThread(sessionActor, "first");
    input.setDraft("Returned draft");
    connection.resolve(true);
    await submitting;
    expect(host.runtimeSettings.requestModel).not.toHaveBeenCalled();
    expect(input.draft).toBe("Returned draft");
  });

  it("publishes a slash command replacement before the draft typed during execution", async () => {
    const { host, input, ensureConnected, startTurn, showLatest, sessionActor } = createHost("");
    resumeActiveThread(sessionActor, "thread");
    input.setDraft("/goal edit");
    vi.mocked(host.goals.activeGoal).mockReturnValue(threadGoalFixture({ objective: "Current objective" }));
    const connection = deferred<boolean>();
    ensureConnected.mockReturnValue(connection.promise);
    const submitting = submitComposer(host);
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    input.setDraft("Next draft");
    connection.resolve(true);
    await submitting;
    expect(input.draft).toBe("/goal set Current objective\n\nNext draft");
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(showLatest).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("restores slash text and reports current executor errors", async () => {
    const draft = "/web https://obsidian.md/help/plugins/web-viewer Can you read this?";
    const { host, input, startTurn, showLatest } = createHost(draft);
    vi.mocked(host.readWebUrl).mockRejectedValue(new Error("No readable content found for https://obsidian.md/help/plugins/web-viewer"));
    await submitComposer(host);
    expect(input.draft).toBe(draft);
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(host.addSystemMessage).toHaveBeenCalledExactlyOnceWith(
      "No readable content found for https://obsidian.md/help/plugins/web-viewer",
    );
    expect(showLatest).toHaveBeenCalledOnce();
    expect(startTurn).not.toHaveBeenCalled();
    expect(sessionStreamItems(host.sessionActor.getSnapshot())).toEqual([]);
  });

  it.each([
    ["empty", "failed"],
    ["existing", "failed"],
    ["existing", "saved"],
  ] as const)("preserves the next draft and inline editor after a slash goal save from an %s panel (%s)", async (panel, outcome) => {
    const { host, input, sessionActor, starter } = createHost("");
    if (panel === "existing") resumeActiveThread(sessionActor, "thread");
    const saving = deferred<{ kind: "completed"; value: undefined }>();
    const setThreadGoal = vi.fn(() => saving.promise);
    const goals = createGoalCommands({
      sessionActor,
      startThread: starter,
      effects: { setThreadGoal, clearThreadGoal: vi.fn() },
      goalQueries: { snapshot: () => null },
      ensureConnected: host.ensureConnected,
      ensureRestoredThreadLoaded: host.ensureRestoredThreadLoaded,
      addSystemMessage: host.addSystemMessage,
    });
    goals.startEditing("Inline draft");
    input.setDraft("/goal set Ship this");
    host.goals = goals;
    const pending = submitComposer(host);
    await vi.waitFor(() => expect(setThreadGoal).toHaveBeenCalledWith("thread", { objective: "Ship this" }));
    input.setDraft("Next input");
    if (outcome === "saved") saving.resolve({ kind: "completed", value: undefined });
    else saving.reject(new Error("save failed"));
    await pending;
    expect(input.draft).toBe("Next input");
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(sessionActor.getSnapshot().context.ui.goalEditor).toMatchObject({ objectiveDraft: "Inline draft" });
  });

  it.each(["rpc-error", "empty-history", "stale-target"] as const)(
    "preserves unsent reference input after %s without publishing into another thread",
    async (failure) => {
      const attachments: ComposerAttachment[] = [{ kind: "file", name: "attachment", path: "attachment.md", marker: "[[attachment.md]]" }];
      const prefix = "/refer Other Consider this background and these constraints in detail";
      const { host, input, sessionActor, startTurn } = createHost(prefix, {
        input: { attachmentHandler: { saveFiles: async () => attachmentSaveResult(attachments) } },
      });
      input.transferAttachments([new File(["data"], "attachment.md")]);
      await vi.waitFor(() => expect(sessionActor.getSnapshot().context.composer.attachmentSavePending).toBe(false));
      const original = `${prefix}\n[[attachment.md]]`;
      expect(input.draft).toBe(original);
      const response = deferred<{ data: []; nextCursor: null }>();
      const request = vi.fn(() => response.promise);
      const referThread = createThreadReferenceResolver({
        currentClient: () => ({ request }) as unknown as AppServerClient,
        resolveFileReference: host.resolveFileReference,
      });
      host.listedThreads = () => [panelThreadFixture({ id: "other", name: "Other" })];
      host.referThread = referThread;
      const pending = submitComposer(host);
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      if (failure === "stale-target") resumeActiveThread(sessionActor, "another");
      input.setDraft("next message");
      if (failure === "empty-history") response.resolve({ data: [], nextCursor: null });
      else response.reject(new Error("history unavailable"));
      await pending;
      expect(startTurn).not.toHaveBeenCalled();
      expect(input.draft).toBe(failure === "stale-target" ? "next message" : `${original}\n\nnext message`);
      expect(input.captureInputSnapshot().attachments).toEqual(failure === "stale-target" ? [] : attachments);
      expect(host.addSystemMessage.mock.calls).toEqual(
        failure === "stale-target"
          ? []
          : [[failure === "empty-history" ? "Referenced thread has no readable turns." : "history unavailable"]],
      );
    },
  );

  it("keeps an adopted target-changing slash command committed without restoring it over the next draft", async () => {
    const { host, input, sessionActor } = createHost("/resume next");
    host.listedThreads = () => [panelThreadFixture({ id: "thread-next", name: "Next" })];
    vi.mocked(host.resumeThread).mockImplementation(async (threadId) => {
      input.setDraft("next message");
      resumeActiveThread(sessionActor, threadId);
    });
    await submitComposer(host);
    expect(input.draft).toBe("next message");
    expect(host.sessionActor.getSnapshot().context.inputClaim).toBeNull();
  });

  it.each(["persistent", "ordinary", "side-chat"] as const)(
    "keeps an interrupted %s turn busy until matching completion permits switching",
    async (mode) => {
      const { host, interruptTurn, showLatest, sessionActor } = createHost("");
      if (mode === "side-chat") openSideChatFixture(sessionActor, "thread");
      else sessionActor.send(resumedThreadFixture({ ...thread("thread"), ephemeral: mode === "ordinary" }));
      sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });

      await submitComposer(host);

      expect(showLatest).not.toHaveBeenCalled();
      expect(interruptTurn).toHaveBeenCalledWith("thread", "turn");
      expect(host.setStatus).toHaveBeenCalledWith("Interrupt requested.");
      expect(sessionActor.getSnapshot().hasTag("turn-busy")).toBe(true);
      expect(canSwitchToThread(sessionActor.getSnapshot(), "next-thread")).toBe(false);

      const inbound = createChatInboundHandler(
        sessionActor,
        {
          maybeNameThread: vi.fn(),
          executeDynamicTool: vi.fn(),
        },
        host.localItemIds,
      );
      const completion = (turnId: string) =>
        inbound.handleNotification({
          method: "turn/completed",
          params: {
            threadId: "thread",
            turn: appServerTurnFixture({
              id: turnId,
              status: "interrupted",
              startedAt: 1,
              completedAt: 2,
              durationMs: 1,
              itemsView: "summary",
              items: [],
            }),
          },
        });

      completion("previous-turn");
      expect(sessionActor.getSnapshot().hasTag("turn-busy")).toBe(true);
      expect(canSwitchToThread(sessionActor.getSnapshot(), "next-thread")).toBe(false);

      completion("turn");
      expect(sessionActor.getSnapshot().hasTag("turn-busy")).toBe(false);
      expect(canSwitchToThread(sessionActor.getSnapshot(), "next-thread")).toBe(true);
      expect(sessionActor.getSnapshot().context.connection.statusText).toBe("Turn interrupted.");
    },
  );

  it.each(["accepted", "rejected"])("keeps the completed turn's status when its interrupt is %s later", async (outcome) => {
    const reply = deferred<boolean>();
    const { host, sessionActor, interruptTurn } = createHost("");
    host.setStatus.mockImplementation((statusText: string) => sessionActor.send({ type: "connection.status-set", statusText }));
    interruptTurn.mockReturnValue(reply.promise);
    sessionActor.send(resumedThreadFixture("thread"));
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });

    const submitting = submitComposer(host);
    await waitForAsyncWork(() => expect(interruptTurn).toHaveBeenCalledWith("thread", "turn"));
    sessionActor.send({ type: "turn.completed", turnId: "turn", outcome: "interrupted", turnItems: [] });
    if (outcome === "accepted") reply.resolve(true);
    else reply.reject(new Error("Turn already ended"));
    await submitting;

    expect(sessionActor.getSnapshot().context.connection.statusText).toBe("Turn interrupted.");
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });

  it("interrupts a running turn even when the thread rejects direct input", async () => {
    const { host, input, interruptTurn, startTurn, sessionActor } = createHost("unsent draft");
    sessionActor.send(resumedThreadFixture(thread("thread"), { canAcceptDirectInput: false }));
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });

    input.setDraft("unsent draft");
    await submitComposer(host);

    expect(input.draft).toBe("unsent draft");
    expect(interruptTurn).toHaveBeenCalledWith("thread", "turn");
    expect(startTurn).not.toHaveBeenCalled();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
  });
});

const webPage: PreparedInput = {
  text: "https://example.com/ summarize",
  input: [
    { type: "text", text: "https://example.com/ summarize" },
    { type: "additionalContext", key: "codex_panel_web_context", kind: "untrusted", value: "Readable article" },
  ],
};

function webFetchHost(draft: string, options?: Parameters<typeof createHost>[1]) {
  const fixture = createHost(draft, options);
  const fetch = deferred<PreparedInput>();
  const readWebUrl = vi.mocked(fixture.host.readWebUrl).mockReturnValue(fetch.promise);
  return { ...fixture, fetch, readWebUrl };
}

function resumeActiveThread(sessionActor: ReturnType<typeof createChatSessionActor>, id: string): void {
  sessionActor.send(resumedThreadFixture(thread(id)));
}
