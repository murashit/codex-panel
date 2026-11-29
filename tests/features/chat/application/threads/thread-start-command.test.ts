import { describe, expect, it, vi } from "vitest";
import type { RuntimeConfigSnapshot } from "../../../../../src/domain/runtime/settings";
import type { Thread, ThreadActivationSnapshot } from "../../../../../src/domain/threads/model";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { runtimeSnapshotForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { resumedThreadAction } from "../../../../../src/features/chat/application/state/events";
import { activeThreadId, activeThreadState, newConversationEphemeral } from "../../../../../src/features/chat/application/state/model";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import {
  createThreadStartCommand,
  type ThreadStartCommandHost,
} from "../../../../../src/features/chat/application/threads/thread-start-command";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { runtimeConfigFixture } from "../../../../support/runtime-config";
import { threadActivationFixture } from "../../../../support/thread-activation";
import { reservedRuntimeSettings } from "../../support/settings";
import { pendingWebSubmissionFixture } from "../../support/web-submission";

describe("thread start commands", () => {
  it("shares an in-flight creation with a caller inside the creating notification", async () => {
    const sessionActor = createChatSessionActor();
    const startThread = vi.fn().mockResolvedValue(completedActivation(activationFixture(threadFixture("created"))));
    const commands = threadStartCommands({ sessionActor, effects: { startThread, forkThread: vi.fn(), forkSideChat: vi.fn() } });
    let reentrant: ReturnType<typeof commands.startThread> | undefined;
    sessionActor.subscribe(() => {
      if (sessionActor.getSnapshot().matches({ empty: "creating" })) reentrant = commands.startThread();
    });
    const first = commands.startThread();
    expect(reentrant).toBe(first);
    await expect(first).resolves.toMatchObject({ kind: "created-activated" });
    expect(startThread).toHaveBeenCalledOnce();
  });

  it("suppresses activation if the view changes before the activation lock releases", async () => {
    const sessionActor = createChatSessionActor();
    const adopted = deferred<void>();
    const release = deferred<void>();
    const onThreadActivated = vi.fn();
    const commands = threadStartCommands({
      sessionActor,
      onThreadActivated,
      withThreadActivation: async (operation) => {
        const result = await operation();
        adopted.resolve();
        await release.promise;
        return result;
      },
      effects: {
        startThread: vi.fn().mockResolvedValue(completedActivation(activationFixture(threadFixture("created")))),
        forkThread: vi.fn(),
        forkSideChat: vi.fn(),
      },
    });
    const result = commands.startThread();
    await adopted.promise;
    sessionActor.send({ type: "connection.scoped-cleared" });
    release.resolve();
    await expect(result).resolves.toEqual({ kind: "created-not-activated" });
    expect(onThreadActivated).not.toHaveBeenCalled();
  });

  it("keeps creation tied to its original panel when a listener reopens the created thread", async () => {
    const sessionActor = createChatSessionActor();
    const onThreadActivated = vi.fn();
    const recordStartedThread = vi.fn();
    const created = activationFixture(threadFixture("created"));
    const commands = threadStartCommands({
      sessionActor,
      onThreadActivated,
      recordStartedThread,
      effects: { startThread: vi.fn().mockResolvedValue(completedActivation(created)), forkThread: vi.fn(), forkSideChat: vi.fn() },
    });
    const subscription = sessionActor.subscribe(() => {
      if (activeThreadId(sessionActor.getSnapshot()) !== "created") return;
      subscription.unsubscribe();
      sessionActor.send({ type: "active-thread.cleared" });
      sessionActor.send(resumedThreadAction({ response: created }));
    });
    await expect(commands.startThread()).resolves.toEqual({ kind: "created-not-activated" });
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("created");
    expect(recordStartedThread).toHaveBeenCalledOnce();
    expect(onThreadActivated).not.toHaveBeenCalled();
  });

  it.each([false, true])("freezes creation, coalesces callers, and reuses the created identity (temporary=%s)", async (ephemeral) => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral });
    const creating = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const startThread = vi.fn(() => creating.promise);
    const recordStartedThread = vi.fn();
    const commands = threadStartCommands({
      sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread },
      recordStartedThread,
    });
    const pending = commands.startThread("first prompt");
    expect(sessionActor.getSnapshot().matches({ empty: "creating" })).toBe(true);
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: !ephemeral });
    sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral: !ephemeral });
    expect(newConversationEphemeral(sessionActor.getSnapshot())).toBe(ephemeral);
    const concurrent = commands.startThread("second prompt");
    expect(startThread).toHaveBeenCalledExactlyOnceWith({
      ...(ephemeral ? { ephemeral: true } : {}),
      serviceTier: undefined,
      permissions: undefined,
    });
    const started = threadFixture("started", { ephemeral });
    creating.resolve(completedActivation(activationFixture(started, { canAcceptDirectInput: false })));
    await pending;
    await concurrent;
    expect(activeThreadState(sessionActor.getSnapshot())?.canAcceptDirectInput).toBe(false);
    expect(activeThreadState(sessionActor.getSnapshot())?.lifetime).toEqual(
      ephemeral ? { kind: "ephemeral", mode: "ordinary" } : { kind: "persistent" },
    );
    expect(recordStartedThread.mock.calls).toEqual(ephemeral ? [] : [[{ ...started, preview: "first prompt" }]]);
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: !ephemeral });
    await expect(commands.startThread("later prompt")).resolves.toMatchObject({
      kind: "created-activated",
      target: { threadId: "started" },
    });
    expect(startThread).toHaveBeenCalledOnce();
  });

  it.each([false, true])("restores ordinary retry and choice after a creation error (temporary=%s)", async (ephemeral) => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral });
    const startThread = vi
      .fn()
      .mockRejectedValueOnce(new Error("timed out"))
      .mockResolvedValue(completedActivation(activationFixture(threadFixture("retried"))));
    const commands = threadStartCommands({ sessionActor, effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread } });
    await expect(commands.startThread()).rejects.toThrow("timed out");
    expect(sessionActor.getSnapshot().matches("empty")).toBe(true);
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: false });
    expect(newConversationEphemeral(sessionActor.getSnapshot())).toBe(false);
    await expect(commands.startThread()).resolves.toMatchObject({ kind: "created-activated", target: { threadId: "retried" } });
    expect(startThread).toHaveBeenCalledTimes(2);
  });

  it("honors an individual regular choice without changing the global temporary default", async () => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral: true });
    sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: false });
    const startThread = vi.fn().mockResolvedValue(completedActivation(activationFixture(threadFixture("regular"))));
    const commands = threadStartCommands({ sessionActor, effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread } });
    await commands.startThread();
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
      completedActivation(
        activationFixture(threadFixture("started"), {
          model: "gpt-5",
          serviceTier: "fast",
        }),
      ),
    );

    const commands = threadStartCommands({
      sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread },
    });

    await commands.startThread("first prompt");

    expect(startThread).toHaveBeenCalledWith({
      permissions: ":workspace",
      serviceTier: undefined,
    });
    expect(sessionActor.getSnapshot().context.runtime.active.model).toBe("gpt-5");
    expect(sessionActor.getSnapshot().context.runtime.pending).toEqual(reservedRuntimeSettings);
  });

  it("does not activate a delayed new thread after its pending submission is superseded", async () => {
    const sessionActor = createChatSessionActor();
    const submission = pendingWebSubmissionFixture(null);
    const pending = submission.item;
    sessionActor.send({ type: "web-submission.pending", submission });
    const started = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const recordStartedThread = vi.fn();
    const commands = threadStartCommands({
      sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread: vi.fn(() => started.promise) },
      recordStartedThread,
    });

    const starting = commands.startThread(pending.text);
    sessionActor.send(resumedThreadAction({ response: activationFixture(threadFixture("selected")) }));
    started.resolve(completedActivation(activationFixture(threadFixture("delayed"))));

    await expect(starting).resolves.toEqual({ kind: "created-not-activated" });
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("selected");
    expect(recordStartedThread).toHaveBeenCalledWith(threadFixture("delayed", { preview: pending.text }));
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
    const startThread = vi.fn().mockResolvedValue(completedActivation(activationFixture(threadFixture("started"))));
    const commands = threadStartCommands({
      sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread },
      runtimeSnapshotForState: runtimeSnapshotForConfig(startupConfig),
    });

    await commands.startThread();

    expect(startThread).toHaveBeenCalledWith({ serviceTier: "flex", permissions: ":workspace" });
  });

  it("keeps app-server preview when newly started threads already have one", async () => {
    const sessionActor = createChatSessionActor();
    const started = threadFixture("started", { preview: "server preview" });
    const recordStartedThread = vi.fn();
    const commands = threadStartCommands({
      sessionActor,
      effects: {
        forkSideChat: vi.fn(),
        forkThread: vi.fn(),
        startThread: vi.fn().mockResolvedValue(completedActivation(activationFixture(started))),
      },
      recordStartedThread,
    });

    await commands.startThread("local preview");

    expect(recordStartedThread).toHaveBeenCalledWith(started);
  });

  it("does not apply newly started threads after the port returns no activation", async () => {
    const sessionActor = createChatSessionActor();
    const recordStartedThread = vi.fn();
    const commands = threadStartCommands({
      sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread: vi.fn().mockResolvedValue({ kind: "not-started" }) },
      recordStartedThread,
    });

    await expect(commands.startThread("local preview")).resolves.toEqual({ kind: "not-started" });
    expect(activeThreadId(sessionActor.getSnapshot())).toBeNull();
    expect(recordStartedThread).not.toHaveBeenCalled();
  });
  it("inherits independent side settings and adopts the server response without publishing history", async () => {
    const parent = createChatSessionActor();
    parent.send(
      resumedThreadAction({
        response: activationFixture(threadFixture("parent"), {
          approvalPolicyKnown: true,
          permissionProfileKnown: true,
          sandboxPolicyKnown: true,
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
        }),
      }),
    );
    const snapshot = sideChatDraft("parent", "Parent", parent.getSnapshot().context.runtime);
    const sessionActor = createChatSessionActor();
    sessionActor.send({
      type: "panel.fork-draft-applied",
      preparation: snapshot,
    });
    parent.send(resumedThreadAction({ response: activationFixture(threadFixture("parent"), { model: "changed-parent" }) }));
    const response = completedActivation(activationFixture(threadFixture("child"), { model: "server-model", approvalPolicy: "never" }));
    const forkThread = vi.fn().mockResolvedValue(response);
    const createSideChat = vi.fn().mockResolvedValue(response);
    const hydrateCreatedFork = vi.fn();
    const recordStartedThread = vi.fn();
    const commands = threadStartCommands({
      sessionActor,
      effects: { forkSideChat: createSideChat, forkThread, startThread: vi.fn() },
      hydrateCreatedFork,
      recordStartedThread,
    });
    await commands.startThread();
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
    expect(sessionActor.getSnapshot().context.threadStream.stableItems).toEqual([]);
    expect(sessionActor.getSnapshot().context.runtime.active.model).toBe("server-model");
    expect(sessionActor.getSnapshot().context.runtime.active.approvalPolicy).toBe("never");
    expect(sessionActor.getSnapshot().context.runtime.pending.collaborationMode).toEqual({ kind: "set", value: "plan" });
  });
});

function threadStartCommands(overrides: Pick<ThreadStartCommandHost, "sessionActor" | "effects"> & Partial<ThreadStartCommandHost>) {
  return createThreadStartCommand({
    withThreadActivation: async (operation) => operation(),
    onThreadActivated: vi.fn(),
    hydrateCreatedFork: vi.fn(),
    runtimeSnapshotForState: runtimeSnapshotForConfig(),
    recordStartedThread: vi.fn(),
    ...overrides,
  });
}

function runtimeSnapshotForConfig(config: RuntimeConfigSnapshot | null = null) {
  return (state: Parameters<typeof runtimeSnapshotForSession>[0]) =>
    runtimeSnapshotForSession(state, {
      runtimeConfigSnapshot: () => config,
      rateLimitsSnapshot: () => null,
      modelsSnapshot: () => [],
    });
}

function threadFixture(id: string, overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
    recencyAt: null,
    ...overrides,
  });
}

function activationFixture(thread: Thread, overrides: Partial<ThreadActivationSnapshot> = {}): ThreadActivationSnapshot {
  return threadActivationFixture(thread, {
    model: "gpt-5",
    approvalPolicyKnown: false,
    sandboxPolicyKnown: false,
    permissionProfileKnown: false,
    ...overrides,
  });
}

function completedActivation(value: ThreadActivationSnapshot): EffectOutcome<ThreadActivationSnapshot> {
  return { kind: "completed", value };
}
