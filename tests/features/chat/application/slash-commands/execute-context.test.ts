import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ThreadGoal } from "../../../../../src/domain/threads/goal";
import type { Thread } from "../../../../../src/domain/threads/model";
import { executeContextSlashCommand } from "../../../../../src/features/chat/application/slash-commands/execute-context";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { slashGoalsFixture, slashSubmissionFixture } from "../../support/slash-command-ports";

type ContextCommandContext = Parameters<typeof executeContextSlashCommand>[2];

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

    await executeContextSlashCommand("refer", '"Alpha" A question', ctx);

    expect(ctx.referThread).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Cannot reference a thread without composer input context.");
  });

  it("rejects /refer for the active thread", async () => {
    const ctx = context({
      activeThreadId: "thread-1",
      listedThreads: [thread({ id: "thread-1", name: "Current" })],
    });

    await executeContextSlashCommand("refer", '"Current" Continue this', ctx);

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
        await executeContextSlashCommand("web", `${url}${separator}${body}  `, ctx);
        expect(ctx.readWebUrl).toHaveBeenCalledExactlyOnceWith(url, body, inputSnapshot, ctx.submission.isCurrent);
      }),
      { examples: [["https://example.com/article", "\t", "first\nsecond  line"]] },
    );
  });

  it("rejects /web when no composer input snapshot is available", async () => {
    const ctx = context();

    await executeContextSlashCommand("web", "https://example.com/article Summarize this", ctx);

    expect(ctx.readWebUrl).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Cannot read a web URL without composer input context.");
  });

  it("sets, pauses, resumes, and clears goals", async () => {
    const currentGoal = goal();
    const ctx = context();
    ctx.goals.activeGoal = vi.fn(() => currentGoal);

    await executeContextSlashCommand("goal", "set Ship this", ctx);
    await executeContextSlashCommand("goal", "pause", ctx);
    await executeContextSlashCommand("goal", "resume", ctx);
    await executeContextSlashCommand("goal", "clear", ctx);

    expect(ctx.goals.setObjective).toHaveBeenCalledWith("Ship this", ctx.submission);
    expect(ctx.goals.setStatus).toHaveBeenCalledWith("thread-1", "paused");
    expect(ctx.goals.setStatus).toHaveBeenCalledWith("thread-1", "active");
    expect(ctx.goals.clear).toHaveBeenCalledWith("thread-1");
  });

  it("loads the current goal into the composer for /goal edit", async () => {
    const ctx = context();
    ctx.goals.activeGoal = vi.fn(() => goal({ objective: "Ship goal support" }));

    const result = await executeContextSlashCommand("goal", "edit", ctx);

    expect(result).toEqual({ composerDraft: "/goal set Ship goal support" });
  });

  it.each(["", "edit"])("reports no goal when unset for /goal %s", async (args) => {
    const ctx = context();

    await executeContextSlashCommand("goal", args, ctx);

    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No goal set.");
  });

  it("requires objective text for /goal set", async () => {
    const ctx = context();

    await executeContextSlashCommand("goal", "set", ctx);

    expect(ctx.goals.setObjective).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal set <objective> requires an objective. Usage: /goal set <objective>");
  });

  it("rejects extra arguments for goal subcommands without free text", async () => {
    const currentGoal = goal();
    const ctx = context();
    ctx.goals.activeGoal = vi.fn(() => currentGoal);

    await executeContextSlashCommand("goal", "edit later", ctx);
    await executeContextSlashCommand("goal", "pause later", ctx);
    await executeContextSlashCommand("goal", "resume now", ctx);
    await executeContextSlashCommand("goal", "clear please", ctx);

    expect(ctx.goals.setStatus).not.toHaveBeenCalled();
    expect(ctx.goals.clear).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal edit does not take arguments. Usage: /goal edit");
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal pause does not take arguments. Usage: /goal pause");
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal resume does not take arguments. Usage: /goal resume");
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal clear does not take arguments. Usage: /goal clear");
  });

  it("rejects unknown goal subcommands", async () => {
    const ctx = context();

    await executeContextSlashCommand("goal", "stop", ctx);

    expect(ctx.addSystemMessage).toHaveBeenCalledWith(
      "/goal requires a valid subcommand. Usage: /goal [set <objective>|edit|pause|resume|clear]",
    );
  });

  it("rejects non-set goal mutation without an active thread", async () => {
    const ctx = context({ activeThreadId: null });

    await executeContextSlashCommand("goal", "pause", ctx);

    expect(ctx.goals.setStatus).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No active thread for goal management.");
  });
});
