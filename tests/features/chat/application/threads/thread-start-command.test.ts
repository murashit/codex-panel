import { describe, expect, it, vi } from "vitest";
import type { Thread, ThreadActivationSnapshot } from "../../../../../src/domain/threads/model";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId, activeThreadState, newConversationEphemeral } from "../../../../../src/features/chat/application/state/model";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { runtimeConfigFixture } from "../../../../support/runtime-config";
import { reopenWhen, resumeSession } from "../../support/activation-event";
import { reservedRuntimeSettings } from "../../support/settings";
import { threadActivationFixture } from "../../support/thread-activation";
import { threadStartFixture } from "../../support/thread-start";
import { pendingWebSubmissionFixture } from "../../support/web-submission";

describe("thread start commands", () => {
  it("publishes a superseded creation without marking the replacement as ready", async () => {
    const sessionActor = createChatSessionActor();
    const old = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const replacement = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const startThread = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise);
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(sessionActor, { startThread }, { recordStartedThread });
    const first = start();
    sessionActor.send({ type: "panel.view-state-cleared" });
    const second = start();
    old.resolve(completedActivation("superseded"));
    await expect(first).resolves.toBeNull();
    expect(recordStartedThread).toHaveBeenCalledWith(panelThreadFixture({ id: "superseded" }));
    expect(sessionActor.getSnapshot().matches({ display: { empty: "creating" } })).toBe(true);
    replacement.resolve(completedActivation("replacement"));
    await expect(second).resolves.toMatchObject({ threadId: "replacement" });
    expect(startThread).toHaveBeenCalledTimes(2);
  });

  it("settles requests made while awaiting resume or after the panel closes", async () => {
    const sessionActor = createChatSessionActor();
    const startThread = vi.fn();
    const start = threadStartFixture(sessionActor, { startThread });
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "existing", fallbackTitle: null });
    const requests: ReturnType<typeof start>[] = [];
    sessionActor.subscribe(() => {
      if (requests.length < 2) requests.push(start());
    });
    sessionActor.send({ type: "composer.draft-set", draft: "wait" });
    await expect(Promise.all(requests)).resolves.toEqual([null]);
    sessionActor.stop();
    await expect(start()).resolves.toBeNull();
    expect(startThread).not.toHaveBeenCalled();
  });

  it("suppresses activation if the view changes before the activation lock releases", async () => {
    const sessionActor = createChatSessionActor();
    const adopted = deferred();
    const release = deferred();
    const onThreadActivated = vi.fn();
    const start = threadStartFixture(
      sessionActor,
      { startThread: vi.fn().mockResolvedValue(completedActivation("created")) },
      {
        onThreadActivated,
        withThreadActivation: async (operation) => {
          const result = await operation();
          adopted.resolve();
          await release.promise;
          return result;
        },
      },
    );
    const result = start();
    await adopted.promise;
    sessionActor.send({ type: "connection.scoped-cleared" });
    release.resolve();
    await expect(result).resolves.toBeNull();
    expect(onThreadActivated).not.toHaveBeenCalled();
  });

  it("keeps creation tied to its original panel when a listener reopens the created thread", async () => {
    const sessionActor = createChatSessionActor();
    const onThreadActivated = vi.fn();
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(
      sessionActor,
      { startThread: vi.fn().mockResolvedValue(completedActivation("created")) },
      { onThreadActivated, recordStartedThread },
    );
    reopenWhen(sessionActor, "created", (snapshot) => activeThreadId(snapshot) === "created");
    await expect(start()).resolves.toBeNull();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("created");
    expect(recordStartedThread).toHaveBeenCalledOnce();
    expect(onThreadActivated).not.toHaveBeenCalled();
  });

  it.each([false, true])("freezes the conversation choice through creation (temporary=%s)", async (ephemeral) => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral });
    const creating = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const startThread = vi.fn(() => creating.promise);
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(sessionActor, { startThread }, { recordStartedThread });
    const pending = start("first prompt");
    expect(sessionActor.getSnapshot().matches({ display: { empty: "creating" } })).toBe(true);
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: !ephemeral });
    sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral: !ephemeral });
    expect(newConversationEphemeral(sessionActor.getSnapshot())).toBe(ephemeral);
    expect(startThread).toHaveBeenCalledExactlyOnceWith({
      ...(ephemeral ? { ephemeral: true } : {}),
      serviceTier: undefined,
      permissions: undefined,
    });
    const started = panelThreadFixture({ id: "started", ephemeral });
    creating.resolve(completedActivation(started, { canAcceptDirectInput: false }));
    await pending;
    expect(activeThreadState(sessionActor.getSnapshot())?.canAcceptDirectInput).toBe(false);
    expect(activeThreadState(sessionActor.getSnapshot())?.lifetime).toEqual(
      ephemeral ? { kind: "ephemeral", mode: "ordinary" } : { kind: "persistent" },
    );
    expect(recordStartedThread.mock.calls).toEqual(ephemeral ? [] : [[{ ...started, preview: "first prompt" }]]);
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: !ephemeral });
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("started");
    expect(startThread).toHaveBeenCalledOnce();
  });

  it.each([false, true])("restores ordinary retry and choice after a creation error (temporary=%s)", async (ephemeral) => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral });
    const startThread = vi.fn().mockRejectedValueOnce(new Error("timed out")).mockResolvedValue(completedActivation("retried"));
    const start = threadStartFixture(sessionActor, { startThread });
    await expect(start()).rejects.toThrow("timed out");
    expect(sessionActor.getSnapshot().matches({ display: "empty" })).toBe(true);
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: false });
    expect(newConversationEphemeral(sessionActor.getSnapshot())).toBe(false);
    await expect(start()).resolves.toMatchObject({ threadId: "retried" });
    expect(startThread).toHaveBeenCalledTimes(2);
  });

  it("honors an individual regular choice without changing the global temporary default", async () => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral: true });
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: false });
    const startThread = vi.fn().mockResolvedValue(completedActivation("regular"));
    const start = threadStartFixture(sessionActor, { startThread });
    await start();
    expect(startThread).toHaveBeenCalledWith({ permissions: undefined, serviceTier: undefined });
    sessionActor.send({ type: "active-thread.cleared" });
    expect(newConversationEphemeral(sessionActor.getSnapshot())).toBe(true);
  });

  it("keeps empty-panel runtime reservations when starting the first thread", async () => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({
      type: "runtime.pending-intent-patched",
      patch: reservedRuntimeSettings,
    });
    const startThread = vi.fn().mockResolvedValue(
      completedActivation("started", {
        model: "gpt-5",
        serviceTier: "fast",
        reasoningEffort: "medium",
        approvalsReviewer: "user",
      }),
    );

    const start = threadStartFixture(sessionActor, { startThread });

    await start("first prompt");

    expect(startThread).toHaveBeenCalledWith({
      permissions: ":workspace",
      serviceTier: undefined,
    });
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("started");
    expect(sessionActor.getSnapshot().context.runtime.active).toMatchObject({
      model: "gpt-5",
      reasoningEffort: "medium",
      serviceTier: "fast",
      approvalsReviewer: "user",
      collaborationMode: null,
    });
    expect(sessionActor.getSnapshot().context.runtime.pending).toEqual(reservedRuntimeSettings);
  });

  it("does not activate a delayed new thread after its pending submission is superseded", async () => {
    const sessionActor = createChatSessionActor();
    const submission = pendingWebSubmissionFixture(null);
    const pending = submission.item;
    sessionActor.send({ type: "web-submission.pending", submission });
    const started = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(sessionActor, { startThread: vi.fn(() => started.promise) }, { recordStartedThread });

    const starting = start(pending.text);
    sessionActor.send({ type: "active-thread.cleared" });
    resumeSession(sessionActor, "selected");
    started.resolve(completedActivation("delayed"));

    await expect(starting).resolves.toBeNull();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("selected");
    expect(recordStartedThread).toHaveBeenCalledWith(panelThreadFixture({ id: "delayed", preview: pending.text }));
  });

  it("starts threads with service tier and permissions from effective config", async () => {
    const sessionActor = createChatSessionActor();
    const baseConfig = runtimeConfigFixture();
    const startupConfig = {
      ...baseConfig,
      serviceTier: "flex",
      startupPermissions: {
        ...baseConfig.startupPermissions,
        activePermissionProfile: { id: ":workspace", extends: null },
      },
    };
    const startThread = vi.fn().mockResolvedValue(completedActivation("started"));
    const start = threadStartFixture(
      sessionActor,
      { startThread },
      {
        runtimeSnapshotForState: (state) =>
          runtimeSettingsForSession(state, { runtimeConfigSnapshot: () => startupConfig, modelsSnapshot: () => [] }),
      },
    );

    await start();

    expect(startThread).toHaveBeenCalledWith({ serviceTier: "flex", permissions: ":workspace" });
  });

  it("keeps app-server preview when newly started threads already have one", async () => {
    const sessionActor = createChatSessionActor();
    const started = panelThreadFixture({ id: "started", preview: "server preview" });
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(
      sessionActor,
      { startThread: vi.fn().mockResolvedValue(completedActivation(started)) },
      { recordStartedThread },
    );

    await start("local preview");

    expect(recordStartedThread).toHaveBeenCalledWith(started);
  });

  it("does not apply newly started threads after the port returns no activation", async () => {
    const sessionActor = createChatSessionActor();
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(
      sessionActor,
      { startThread: vi.fn().mockResolvedValue({ kind: "not-started" }) },
      { recordStartedThread },
    );

    await expect(start("local preview")).resolves.toBeNull();
    expect(activeThreadId(sessionActor.getSnapshot())).toBeNull();
    expect(recordStartedThread).not.toHaveBeenCalled();
  });
  it("inherits independent side settings and adopts the server response without publishing history", async () => {
    const parent = createChatSessionActor();
    resumeSession(parent, "parent", {
      model: "parent-model",
      reasoningEffort: "high",
      serviceTier: "fast",
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      activePermissionProfile: { id: "trusted", extends: null },
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: ["/vault"],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
      collaborationMode: "plan",
    });
    const snapshot = sideChatDraft("parent", "Parent", parent.getSnapshot().context.runtime);
    const sessionActor = createChatSessionActor();
    sessionActor.send({
      type: "panel.fork-draft-applied",
      preparation: snapshot,
    });
    parent.send({ type: "connection.scoped-cleared" });
    resumeSession(parent, "parent", { model: "changed-parent" });
    const response = completedActivation("child", { model: "server-model", approvalPolicy: "never" });
    const forkThread = vi.fn().mockResolvedValue(response);
    const createSideChat = vi.fn().mockResolvedValue(response);
    const hydrateCreatedFork = vi.fn();
    const recordStartedThread = vi.fn();
    const start = threadStartFixture(
      sessionActor,
      { forkSideChat: createSideChat, forkThread },
      { hydrateCreatedFork, recordStartedThread },
    );
    await start();
    const inherited = {
      model: "parent-model",
      reasoningEffort: "high",
      serviceTier: "fast",
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      permissions: "trusted",
    };
    expect(createSideChat).toHaveBeenCalledWith("parent", inherited, expect.any(Function));
    expect(forkThread).not.toHaveBeenCalled();
    expect(hydrateCreatedFork).not.toHaveBeenCalled();
    expect(recordStartedThread).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.threadStream.history.items).toEqual([]);
    expect(sessionActor.getSnapshot().context.runtime.active.model).toBe("server-model");
    expect(sessionActor.getSnapshot().context.runtime.active.approvalPolicy).toBe("never");
    expect(sessionActor.getSnapshot().context.runtime.pending.collaborationMode).toEqual({ kind: "set", value: "plan" });
  });
});

function completedActivation(
  thread: Thread | string,
  overrides: Partial<ThreadActivationSnapshot> = {},
): EffectOutcome<ThreadActivationSnapshot> {
  return {
    kind: "completed",
    value: threadActivationFixture(thread, {
      model: "gpt-5",
      approvalPolicyKnown: false,
      sandboxPolicyKnown: false,
      permissionProfileKnown: false,
      ...overrides,
    }),
  };
}
