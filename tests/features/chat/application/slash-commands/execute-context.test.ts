import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ThreadGoal } from "../../../../../src/domain/threads/goal";
import type { Thread } from "../../../../../src/domain/threads/model";
import { contextSlashCommands } from "../../../../../src/features/chat/application/slash-commands/execute-context";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { slashGoalsFixture, slashSubmissionFixture } from "../../support/slash-command-ports";

type ContextCommandContext = Parameters<typeof contextSlashCommands.refer>[0];

function context(overrides: Partial<ContextCommandContext> = {}): ContextCommandContext {
  return {
    activeThreadId: "thread-1",
    listedThreads: [thread({ id: "thread-1", name: "Current" })],
    submission: slashSubmissionFixture(),
    referThread: vi.fn(),
    readWebUrl: vi.fn(),
    goals: slashGoalsFixture(),
    addSystemMessage: vi.fn(),
    addStructuredSystemMessage: vi.fn(),
    ...overrides,
  };
}

function thread(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "thread-1",
    preview: "Preview",
    ...overrides,
  });
}
function goal(overrides: Partial<ThreadGoal> = {}): ThreadGoal {
  return threadGoalFixture({ threadId: "thread-1", ...overrides });
}
describe("context slash commands", () => {
  it("rejects /refer when no composer input snapshot is available", async () => {
    const target = thread({ id: "thread-alpha", name: "Alpha" });
    const ctx = context({
      listedThreads: [thread({ id: "thread-current", name: "Current" }), target],
    });

    await contextSlashCommands.refer(ctx, '"Alpha" A question');

    expect(ctx.referThread).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Cannot reference a thread without composer input context.");
  });

  it("rejects /refer for the active thread", async () => {
    const ctx = context({
      activeThreadId: "thread-1",
      listedThreads: [thread({ id: "thread-1", name: "Current" })],
    });

    await contextSlashCommands.refer(ctx, '"Current" Continue this');

    expect(ctx.referThread).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Use the current thread directly instead of referencing it.");
  });

  it("passes a URL and the complete optional message to the web reader", async () => {
    const inputSnapshot = emptyComposerInputSnapshot();
    const message = fc.oneof(
      fc.constant(""),
      fc.string({ unit: "binary" }).map((text) => text.trim()),
    );
    await fc.assert(
      fc.asyncProperty(fc.webUrl(), fc.constantFrom(" ", "\t", "\n", " \t\n"), message, async (url, separator, body) => {
        const ctx = context({ inputSnapshot, readWebUrl: vi.fn().mockResolvedValue({ text: url, input: [{ type: "text", text: url }] }) });
        await contextSlashCommands.web(ctx, `${url}${separator}${body}  `);
        expect(ctx.readWebUrl).toHaveBeenCalledExactlyOnceWith(url, body, inputSnapshot, ctx.submission.isCurrent);
      }),
      { examples: [["https://example.com/article", "\t", "first\nsecond  line"]] },
    );
  });

  it("rejects /web when no composer input snapshot is available", async () => {
    const ctx = context();

    await contextSlashCommands.web(ctx, "https://example.com/article Summarize this");

    expect(ctx.readWebUrl).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Cannot read a web URL without composer input context.");
  });

  it("sets, pauses, resumes, and clears goals", async () => {
    const currentGoal = goal();
    const ctx = context();
    ctx.goals.activeGoal = vi.fn(() => currentGoal);

    await contextSlashCommands.goal(ctx, "set Ship this");
    expect(ctx.goals.setObjective).toHaveBeenCalledWith("Ship this", ctx.submission);

    await contextSlashCommands.goal(ctx, "pause");
    expect(ctx.goals.setStatus).toHaveBeenLastCalledWith("thread-1", "paused");

    await contextSlashCommands.goal(ctx, "resume");
    expect(ctx.goals.setStatus).toHaveBeenLastCalledWith("thread-1", "active");

    await contextSlashCommands.goal(ctx, "clear");
    expect(ctx.goals.clear).toHaveBeenCalledWith("thread-1");
  });

  it("loads the current goal into the composer for /goal edit", async () => {
    const ctx = context();
    ctx.goals.activeGoal = vi.fn(() => goal({ objective: "Ship goal support" }));

    const result = await contextSlashCommands.goal(ctx, "edit");

    expect(result).toEqual({ composerDraft: "/goal set Ship goal support" });
  });

  it.each(["", "edit"])("reports no goal when unset for /goal %s", async (args) => {
    const ctx = context();

    await contextSlashCommands.goal(ctx, args);

    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No goal set.");
  });

  it("requires objective text for /goal set", async () => {
    const ctx = context();

    await contextSlashCommands.goal(ctx, "set");

    expect(ctx.goals.setObjective).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal set <objective> requires an objective. Usage: /goal set <objective>");
  });

  it.each(["edit", "pause", "resume", "clear"])("rejects extra arguments for /goal %s", async (subcommand) => {
    const ctx = context();
    ctx.goals.activeGoal = vi.fn(() => goal());

    const result = await contextSlashCommands.goal(ctx, `${subcommand} later`);

    expect(result).toBeUndefined();
    expect(ctx.goals.setStatus).not.toHaveBeenCalled();
    expect(ctx.goals.clear).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledExactlyOnceWith(`/goal ${subcommand} does not take arguments. Usage: /goal ${subcommand}`);
  });

  it("rejects unknown goal subcommands", async () => {
    const ctx = context();

    await contextSlashCommands.goal(ctx, "stop");

    expect(ctx.addSystemMessage).toHaveBeenCalledWith(
      "/goal requires a valid subcommand. Usage: /goal [set <objective>|edit|pause|resume|clear]",
    );
  });

  it("rejects non-set goal mutation without an active thread", async () => {
    const ctx = context({ activeThreadId: null });

    await contextSlashCommands.goal(ctx, "pause");

    expect(ctx.goals.setStatus).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No active thread for goal management.");
  });
});
