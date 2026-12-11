import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { PreparedInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { slashCommandFixture } from "./panel-host.test-support";

describe("context slash commands", () => {
  it("sends the matching non-active thread as context when the active title also matches /refer", async () => {
    const active = panelThreadFixture({ id: "active", name: "Alpha plan" });
    const other = panelThreadFixture({ id: "other", name: "Alpha background" });
    const inputSnapshot = { ...emptyComposerInputSnapshot(), attachedActiveNote: { name: "Plan", path: "Plan.md", linktext: "Plan" } };
    const host = slashCommandFixture({ activeThread: active, listedThreads: [active, other], inputSnapshot });
    const prepared: PreparedInput = {
      text: "Summarize",
      input: [
        { type: "text", text: "Summarize" },
        { type: "additionalContext", key: "codex_panel_referenced_thread", kind: "untrusted", value: "Other conversation" },
      ],
    };
    vi.mocked(host.referThread).mockResolvedValue(prepared);

    const result = await host.execute("refer", "Alpha Summarize");

    expect(host.referThread).toHaveBeenCalledExactlyOnceWith(other, "Summarize", inputSnapshot);
    expect(result).toEqual({ kind: "send-input", input: prepared });
  });

  it("rejects /refer for the active thread", async () => {
    const ctx = slashCommandFixture();

    await expect(ctx.execute("refer", '"Current" Continue this')).resolves.toEqual({ kind: "keep-draft" });

    expect(ctx.referThread).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Use the current thread directly instead of referencing it.");
  });

  it("passes a URL and the complete optional message to the web reader", async () => {
    const inputSnapshot = emptyComposerInputSnapshot();
    const ctx = slashCommandFixture({ inputSnapshot });
    const message = fc.oneof(
      fc.constant(""),
      fc.string({ unit: "binary" }).map((text) => text.trim()),
    );
    await fc.assert(
      fc.asyncProperty(fc.webUrl(), fc.constantFrom(" ", "\t", "\n", " \t\n"), message, async (url, separator, body) => {
        const input: PreparedInput = { text: url, input: [{ type: "text", text: url }] };
        vi.mocked(ctx.readWebUrl).mockClear().mockResolvedValue(input);
        await expect(ctx.execute("web", `${url}${separator}${body}  `)).resolves.toEqual({ kind: "send-input", input });
        expect(ctx.readWebUrl).toHaveBeenCalledExactlyOnceWith(url, body, inputSnapshot, ctx.submission.isCurrent);
      }),
      { examples: [["https://example.com/article", "\t", "first\nsecond  line"]] },
    );
  });

  it.each([
    { panel: "regular", provenance: { kind: "interactive" } },
    { panel: "subagent", provenance: { kind: "subagent", parentThreadId: "parent" } },
  ] as const)("shows the current goal for /goal in a persistent $panel panel", async ({ provenance }) => {
    const host = slashCommandFixture({ activeThread: panelThreadFixture({ id: "current", provenance }) });
    vi.mocked(host.goals.activeGoal).mockReturnValue(threadGoalFixture({ threadId: "current", tokensUsed: 42, timeUsedSeconds: 3721 }));

    await expect(host.execute("goal")).resolves.toEqual({ kind: "consumed" });

    expect(host.addStructuredSystemMessage).toHaveBeenCalledWith("Thread goal", [
      {
        auditFacts: [
          { key: "status", value: "active" },
          { key: "objective", value: "Finish" },
          { key: "tokens", value: "42" },
          { key: "elapsed", value: "1h 2m" },
        ],
      },
    ]);
    expect(host.goals.setObjective).not.toHaveBeenCalled();
  });

  it("sets, pauses, resumes, and clears goals", async () => {
    const currentGoal = threadGoalFixture({ threadId: "thread-1" });
    const ctx = slashCommandFixture();
    ctx.goals.activeGoal = vi.fn(() => currentGoal);

    await ctx.execute("goal", "set Ship this");
    expect(ctx.goals.setObjective).toHaveBeenCalledWith("Ship this", ctx.submission);

    await ctx.execute("goal", "pause");
    expect(ctx.goals.setStatus).toHaveBeenLastCalledWith("thread-1", "paused");

    await ctx.execute("goal", "resume");
    expect(ctx.goals.setStatus).toHaveBeenLastCalledWith("thread-1", "active");

    await ctx.execute("goal", "clear");
    expect(ctx.goals.clear).toHaveBeenCalledWith("thread-1");
  });

  it("loads the current goal into the composer for /goal edit", async () => {
    const ctx = slashCommandFixture();
    ctx.goals.activeGoal = vi.fn(() => threadGoalFixture({ threadId: "thread-1", objective: "Ship goal support" }));

    const result = await ctx.execute("goal", "edit");

    expect(result).toEqual({ kind: "replace-draft", text: "/goal set Ship goal support" });
  });

  it.each(["", "edit"])("reports no goal when unset for /goal %s", async (args) => {
    const ctx = slashCommandFixture();

    await ctx.execute("goal", args);

    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No goal set.");
  });

  it("requires objective text for /goal set", async () => {
    const ctx = slashCommandFixture();

    await ctx.execute("goal", "set");

    expect(ctx.goals.setObjective).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("/goal set <objective> requires an objective. Usage: /goal set <objective>");
  });

  it.each(["edit", "pause", "resume", "clear"])("rejects extra arguments for /goal %s", async (subcommand) => {
    const ctx = slashCommandFixture();
    ctx.goals.activeGoal = vi.fn(() => threadGoalFixture({ threadId: "thread-1" }));

    const result = await ctx.execute("goal", `${subcommand} later`);

    expect(result).toEqual({ kind: "consumed" });
    expect(ctx.goals.setStatus).not.toHaveBeenCalled();
    expect(ctx.goals.clear).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledExactlyOnceWith(`/goal ${subcommand} does not take arguments. Usage: /goal ${subcommand}`);
  });

  it("rejects unknown goal subcommands", async () => {
    const ctx = slashCommandFixture();

    await ctx.execute("goal", "stop");

    expect(ctx.addSystemMessage).toHaveBeenCalledWith(
      "/goal requires a valid subcommand. Usage: /goal [set <objective>|edit|pause|resume|clear]",
    );
  });

  it("rejects non-set goal mutation without an active thread", async () => {
    const ctx = slashCommandFixture({ activeThread: null });

    await ctx.execute("goal", "pause");

    expect(ctx.goals.setStatus).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No active thread for goal management.");
  });
});
