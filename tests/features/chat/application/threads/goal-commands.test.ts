import { describe, expect, it, vi } from "vitest";
import type { ThreadActivationSnapshot } from "../../../../../src/domain/threads/model";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { resumedThreadAction } from "../../../../../src/features/chat/application/state/events";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import {
  createGoalCommands as createGoalCommandsImpl,
  type ThreadGoalEffects,
} from "../../../../../src/features/chat/application/threads/goal-commands";
import { createThreadStartCommand } from "../../../../../src/features/chat/application/threads/thread-start-command";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadActivationFixture } from "../../../../support/thread-activation";
import { resumedThreadFixture } from "../../support/activation-event";
import { sessionFixture } from "../../support/state";

type GoalCommandsHost = Parameters<typeof createGoalCommandsImpl>[0];

function createGoalCommands(
  host: Omit<GoalCommandsHost, "ensureConnected" | "ensureRestoredThreadLoaded" | "goalQueries" | "startThread" | "addSystemMessage"> &
    Partial<Pick<GoalCommandsHost, "ensureConnected" | "ensureRestoredThreadLoaded" | "goalQueries" | "startThread" | "addSystemMessage">>,
) {
  const context = {
    startThread: vi.fn().mockResolvedValue({ kind: "created-activated", target: { threadId: "thread", revision: 0 } }),
    addSystemMessage: vi.fn(),
    ...host,
    ensureConnected: host.ensureConnected ?? (async () => true),
    ensureRestoredThreadLoaded: host.ensureRestoredThreadLoaded ?? (async () => true),
    goalQueries: host.goalQueries ?? { snapshot: () => null },
  };
  return createGoalCommandsImpl(context);
}

describe("createGoalCommands", () => {
  it("sends only the requested goal changes", async () => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const effects = effectsFixture({
      setThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
      clearThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
    });
    const { setThreadGoal, clearThreadGoal } = effects;
    const addSystemMessage = vi.fn();
    const commands = createGoalCommands({
      sessionActor,
      effects,
      addSystemMessage,
    });

    await commands.setObjective(" Updated ");
    await commands.setStatus("thread", "paused");
    await commands.clear("thread");

    expect(setThreadGoal).toHaveBeenCalledWith("thread", { objective: "Updated" });
    expect(setThreadGoal).toHaveBeenCalledWith("thread", { status: "paused" });
    expect(clearThreadGoal).toHaveBeenCalledWith("thread");
    expect(addSystemMessage).not.toHaveBeenCalledWith("Goal updated.");
  });

  it("does not mark unavailable or failed goal mutations as committed", async () => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const effects = effectsFixture({
      setThreadGoal: vi.fn().mockResolvedValue({ kind: "not-started" }),
      clearThreadGoal: vi.fn().mockRejectedValue(new Error("offline")),
    });
    const commands = createGoalCommands({
      sessionActor,
      effects,
    });

    await expect(commands.setObjective("Stale")).resolves.toBe(false);
    await expect(commands.clear("thread")).resolves.toBe(false);
  });

  it("blocks goal mutations in side chats before calling app-server", async () => {
    const state = sessionFixture({
      activeThread: {
        id: "side",
        lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: "Source" },
      },
    });
    const sessionActor = createChatSessionActor(state);
    const effects = effectsFixture();
    const addSystemMessage = vi.fn();
    const commands = createGoalCommands({
      sessionActor,
      effects,
      startThread: vi.fn().mockResolvedValue({ kind: "created-activated", target: { threadId: "side", revision: 0 } }),
      addSystemMessage,
    });

    await expect(commands.setObjective("Ship")).resolves.toBe(false);
    await expect(commands.clear("side")).resolves.toBe(false);

    expect(effects.setThreadGoal).not.toHaveBeenCalled();
    expect(effects.clearThreadGoal).not.toHaveBeenCalled();
    expect(addSystemMessage).toHaveBeenCalledWith("Goals are unavailable in side chats.");
  });

  it.each(["before-save", "during-connection", "already-created"] as const)(
    "never creates or mutates a saved goal from a temporary conversation (%s)",
    async (phase) => {
      const sessionActor = createChatSessionActor();
      if (phase === "already-created") {
        sessionActor.send(
          resumedThreadAction({ response: threadActivationFixture(panelThreadFixture({ id: "temporary", ephemeral: true })) }),
        );
      } else if (phase === "before-save") sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: true });
      const connection = deferred<boolean>();
      const ensureConnected = vi.fn(() => connection.promise);
      const startThread = vi.fn();
      const effects = effectsFixture();
      const commands = createGoalCommands({ sessionActor, effects, startThread, ensureConnected, addSystemMessage: vi.fn() });
      const pending = commands.saveObjective("Keep this goal");
      await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledTimes(phase === "during-connection" ? 1 : 0));
      if (phase === "during-connection") sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral: true });
      connection.resolve(true);
      await expect(pending).resolves.toBe(false);
      expect(startThread).not.toHaveBeenCalled();
      expect(effects.setThreadGoal).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["status", "success"],
    ["status", "failure"],
    ["clear", "success"],
    ["clear", "failure"],
  ] as const)("ignores old %s %s after returning to the same thread", async (operation, outcome) => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const update = deferred<EffectOutcome<void>>();
    const effect = vi.fn(() => update.promise);
    const effects = effectsFixture(operation === "status" ? { setThreadGoal: effect } : { clearThreadGoal: effect });
    const addSystemMessage = vi.fn();
    const commands = createGoalCommands({ sessionActor, effects, startThread: vi.fn(), addSystemMessage });
    const pending = operation === "status" ? commands.setStatus("thread", "paused") : commands.clear("thread");
    await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce());
    sessionActor.send({ type: "active-thread.cleared" });
    reopenThread(sessionActor);
    if (outcome === "success") update.resolve(completed(undefined));
    else update.reject(new Error("offline"));

    await expect(pending).resolves.toBe(false);
    expect(addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not clear a stale goal when the panel returns to the same thread during connection", async () => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const effects = effectsFixture();
    const commands = createGoalCommands({
      sessionActor,
      effects,
    });

    const pending = commands.clear("thread");
    sessionActor.send({ type: "active-thread.cleared" });
    reopenThread(sessionActor);

    await expect(pending).resolves.toBe(false);
    expect(effects.clearThreadGoal).not.toHaveBeenCalled();
  });

  it("does not set a goal on an old panel target after returning to the same thread during connection", async () => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const connection = deferred<boolean>();
    const effects = effectsFixture();
    const ensureConnected = vi.fn(() => connection.promise);
    const addSystemMessage = vi.fn();
    const commands = createGoalCommands({
      sessionActor,
      effects,
      ensureConnected,
      addSystemMessage,
    });

    const pending = commands.setObjective("Finish");
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    sessionActor.send({ type: "active-thread.cleared" });
    reopenThread(sessionActor);
    connection.resolve(true);

    await expect(pending).resolves.toBe(false);
    expect(effects.setThreadGoal).not.toHaveBeenCalled();
    expect(addSystemMessage).not.toHaveBeenCalled();
  });

  it.each(["unchanged", "edited", "reopened", "failed"] as const)("finishes a save with an %s editor", async (scenario) => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const saving = deferred<EffectOutcome<void>>();
    const effects = effectsFixture({ setThreadGoal: vi.fn(() => saving.promise) });
    const commands = createGoalCommands({ sessionActor, effects, startThread: vi.fn(), addSystemMessage: vi.fn() });
    commands.startEditing("Draft A");
    const pending = commands.saveObjective("Draft A");
    await vi.waitFor(() => expect(effects.setThreadGoal).toHaveBeenCalledOnce());
    if (scenario === "edited") commands.updateObjectiveDraft("Draft B");
    if (scenario === "reopened") {
      commands.closeEditor();
      commands.startEditing("Draft A");
    }
    saving.resolve(scenario === "failed" ? { kind: "not-started" } : completed(undefined));
    await pending;
    expect(sessionActor.getSnapshot().context.ui.goalEditor).toEqual(
      scenario === "unchanged" ? null : { objectiveDraft: scenario === "edited" ? "Draft B" : "Draft A" },
    );
  });

  it("keeps edits through thread creation and a failed save, then closes after retry", async () => {
    const sessionActor = createChatSessionActor();
    const creation = deferred<EffectOutcome<ThreadActivationSnapshot>>();
    const startEffect = vi.fn(() => creation.promise);
    const starter = createThreadStartCommand({
      withThreadActivation: async (operation) => operation(),
      onThreadActivated: vi.fn(),
      hydrateCreatedFork: vi.fn().mockResolvedValue(undefined),
      sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread: vi.fn(), startThread: startEffect },
      runtimeSnapshotForState: (state) =>
        runtimeSettingsForSession(state, {
          runtimeConfigSnapshot: () => null,
          modelsSnapshot: () => [],
        }),
      recordStartedThread: vi.fn(),
    });
    const effects = effectsFixture({
      setThreadGoal: vi.fn().mockResolvedValueOnce({ kind: "not-started" }).mockResolvedValue(completed(undefined)),
    });
    const commands = createGoalCommands({ sessionActor, effects, startThread: starter.startThread, addSystemMessage: vi.fn() });
    commands.startEditing("Draft A");
    const pending = commands.saveObjective("Draft A");
    await vi.waitFor(() => expect(startEffect).toHaveBeenCalledOnce());
    commands.updateObjectiveDraft("Draft B");
    creation.resolve(completed(threadActivationFixture(panelThreadFixture({ id: "thread-new" }))));
    await expect(pending).resolves.toBe(false);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread-new");
    expect(sessionActor.getSnapshot().context.ui.goalEditor).toMatchObject({ objectiveDraft: "Draft B" });
    expect(effects.setThreadGoal).toHaveBeenCalledWith("thread-new", { objective: "Draft A" });
    await expect(commands.saveObjective("Draft B")).resolves.toBe(true);
    expect(sessionActor.getSnapshot().context.ui.goalEditor).toBeNull();
    expect(startEffect).toHaveBeenCalledOnce();
  });

  it("does not save a goal through a thread that was created but not activated", async () => {
    const sessionActor = createChatSessionActor();
    const effects = effectsFixture();
    const addSystemMessage = vi.fn();
    const commands = createGoalCommands({
      sessionActor,
      effects,
      startThread: vi.fn().mockResolvedValue({ kind: "created-not-activated" }),
      addSystemMessage,
    });

    await expect(commands.saveObjective("Plan release")).resolves.toBe(false);

    expect(effects.setThreadGoal).not.toHaveBeenCalled();
    expect(addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not start a goal thread when the empty panel changes during connection", async () => {
    const sessionActor = createChatSessionActor();
    const connection = deferred<boolean>();
    const effects = effectsFixture();
    const ensureConnected = vi.fn(() => connection.promise);
    const startThread = vi.fn().mockResolvedValue({ kind: "created-activated", target: { threadId: "thread-new", revision: 0 } });
    const commands = createGoalCommands({
      sessionActor,
      effects,
      ensureConnected,
      startThread,
    });

    const pending = commands.saveObjective("Plan release");
    await vi.waitFor(() => expect(ensureConnected).toHaveBeenCalledOnce());
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "restored", fallbackTitle: "Restored" });
    connection.resolve(true);

    await expect(pending).resolves.toBe(false);
    expect(startThread).not.toHaveBeenCalled();
    expect(effects.setThreadGoal).not.toHaveBeenCalled();
  });

  it("loads an awaiting restored thread before saving its goal", async () => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "restored", fallbackTitle: "Restored" });
    const effects = effectsFixture({
      setThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
    });
    const startThread = vi.fn().mockResolvedValue({ kind: "created-activated", target: { threadId: "new-thread", revision: 0 } });
    const ensureRestoredThreadLoaded = vi.fn(async () => {
      sessionActor.send(resumedThreadFixture(panelThreadFixture({ id: "restored", preview: "Restored" })));
      return true;
    });
    const commands = createGoalCommands({
      sessionActor,
      effects,
      startThread,
      ensureRestoredThreadLoaded,
    });

    await expect(commands.saveObjective("Resume work")).resolves.toBe(true);

    expect(ensureRestoredThreadLoaded).toHaveBeenCalledOnce();
    expect(startThread).not.toHaveBeenCalled();
    expect(effects.setThreadGoal).toHaveBeenCalledWith("restored", {
      objective: "Resume work",
    });
  });

  it("rejects empty goal objective saves before connecting or starting a thread", async () => {
    const sessionActor = createChatSessionActor();
    const effects = effectsFixture();
    const ensureConnected = vi.fn().mockResolvedValue(true);
    const startThread = vi.fn().mockResolvedValue({ kind: "created-activated", target: { threadId: "thread", revision: 0 } });
    const addSystemMessage = vi.fn();
    const commands = createGoalCommands({
      sessionActor,
      effects,
      ensureConnected,
      startThread,
      addSystemMessage,
    });

    await expect(commands.saveObjective("   ")).resolves.toBe(false);

    expect(addSystemMessage).toHaveBeenCalledWith("Goal objective cannot be empty.");
    expect(ensureConnected).not.toHaveBeenCalled();
    expect(startThread).not.toHaveBeenCalled();
  });
});

function effectsFixture(overrides: Partial<ThreadGoalEffects> = {}): ThreadGoalEffects {
  return {
    setThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
    clearThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
    ...overrides,
  };
}

function completed<T>(value: T): EffectOutcome<T> {
  return { kind: "completed", value };
}

function reopenThread(store: ReturnType<typeof createChatSessionActor>): void {
  store.send(
    resumedThreadFixture(
      panelThreadFixture({
        id: "thread",
        preview: "Thread",
      }),
    ),
  );
}
