import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { SlashCommandName } from "../../../../../src/features/chat/application/slash-commands/catalog";
import { executePanelSlashCommand } from "../../../../../src/features/chat/application/slash-commands/execute";
import type { SlashCommandExecutionContext } from "../../../../../src/features/chat/application/slash-commands/execution-contracts";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { slashSubmissionFixture } from "../../support/slash-command-ports";
import { panelSlashHost } from "./panel-host.test-support";

function context({
  activeThreadId = "thread-1",
  listedThreads = [thread({ id: "thread-1", name: "Current" })],
  threadCommandTarget,
  openSideChat = vi.fn(),
}: Partial<Pick<SlashCommandExecutionContext, "activeThreadId" | "listedThreads" | "threadCommandTarget" | "openSideChat">> = {}) {
  const actor = createChatSessionActor();
  if (activeThreadId) actor.send(resumedThreadFixture(activeThreadId));
  const host = panelSlashHost(actor, { listedThreads: () => listedThreads, openSideChat });
  const submission = slashSubmissionFixture();
  const input = threadCommandTarget ? { ...emptyComposerInputSnapshot(), threadCommandTarget } : undefined;
  return {
    ...host,
    submission,
    execute: (command: SlashCommandName, args: string) => executePanelSlashCommand(host, command, args, input, submission),
  };
}

function thread(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "thread-1",
    preview: "Preview",
    ...overrides,
  });
}
describe("slash command validation and routing", () => {
  it.each([
    ["status", "unexpected", "/status does not take arguments. Usage: /status"],
    ["refer", "thread-2", "/refer requires a thread and a message. Usage: /refer <thread> <message>"],
    ["web", "", "/web requires a URL. Usage: /web <url> [message]"],
    ["archive", "", "/archive requires a thread. Usage: /archive <thread>"],
    ["archive", "two words", "/archive requires one thread title. Usage: /archive <thread>"],
    ["rename", "thread-1", "/rename requires a thread and a name. Usage: /rename <thread> <name>"],
  ] as const)("rejects /%s arguments (%s) without running effects", async (command, args, message) => {
    const ctx = context();

    await ctx.execute(command, args);

    expect(ctx.addSystemMessage).toHaveBeenCalledExactlyOnceWith(message);
    expect(ctx.addStructuredSystemMessage).not.toHaveBeenCalled();
    expect(ctx.referThread).not.toHaveBeenCalled();
    expect(ctx.readWebUrl).not.toHaveBeenCalled();
    expect(ctx.threadCommands.archiveThread).not.toHaveBeenCalled();
    expect(ctx.threadCommands.renameThread).not.toHaveBeenCalled();
  });

  it("resumes the latest listed thread for bare /resume", async () => {
    const ctx = context({
      listedThreads: [thread({ id: "latest", name: "Latest" }), thread({ id: "older", name: "Older" })],
    });

    await ctx.execute("resume", "");

    expect(ctx.submission.adoptPanelTarget).toHaveBeenCalledOnce();
    expect(ctx.resumeThread).toHaveBeenCalledWith("latest");
  });

  it("shows slash command help as a structured system result", async () => {
    const ctx = context();

    await ctx.execute("help", "");

    expect(ctx.addSystemMessage).not.toHaveBeenCalled();
    expect(ctx.addStructuredSystemMessage).toHaveBeenCalledWith("Available slash commands", [
      expect.objectContaining({ title: "Panel actions", auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/clear" })]) }),
      expect.objectContaining({
        title: "Thread settings",
        auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/goal set <objective>" })]),
      }),
      expect.objectContaining({ title: "Diagnostics", auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/status" })]) }),
      expect.objectContaining({
        title: "Composition",
        auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/web <url> [message]" })]),
      }),
    ]);
  });
});

describe("thread slash commands", () => {
  it("resumes a thread by title argument without accepting ids", async () => {
    const ctx = context({
      listedThreads: [thread({ id: "thread-alpha", name: "Alpha" }), thread({ id: "thread-beta", name: "Beta" })],
    });

    await ctx.execute("resume", "Beta");

    expect(ctx.resumeThread).toHaveBeenCalledExactlyOnceWith("thread-beta");

    await ctx.execute("resume", "thread-alpha");
    expect(ctx.resumeThread).toHaveBeenCalledOnce();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No matching thread: thread-alpha");
  });

  it("uses a completed thread target before falling back to normal title search", async () => {
    const sharedPrefix = "x".repeat(100);
    const completedTitle = `${"x".repeat(93)}...`;
    const target = thread({ id: "target", name: null, preview: `${sharedPrefix} target` });
    const other = thread({ id: "other", name: null, preview: `${sharedPrefix} other` });
    const ctx = context({
      listedThreads: [other, target],
      threadCommandTarget: { command: "resume", threadId: "target", title: completedTitle },
    });

    await ctx.execute("resume", `"${completedTitle}"`);

    expect(ctx.resumeThread).toHaveBeenCalledExactlyOnceWith("target");

    const directInput = context({ listedThreads: [other, target] });
    await directInput.execute("resume", `"${completedTitle}"`);
    expect(directInput.resumeThread).not.toHaveBeenCalled();
    expect(directInput.addSystemMessage).toHaveBeenCalledWith(`No matching thread: ${completedTitle}`);
  });

  it("keeps a same-title replacement safe when the completed archive target disappears", async () => {
    const ctx = context({
      listedThreads: [thread({ id: "replacement", name: "Alpha" })],
      threadCommandTarget: { command: "archive", threadId: "gone", title: "Alpha" },
    });

    await ctx.execute("archive", "Alpha");

    expect(ctx.threadCommands.archiveThread).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledExactlyOnceWith("Completed thread is no longer available: Alpha");
  });

  it("opens a side chat from the active thread", async () => {
    const openSideChat = vi.fn().mockResolvedValue(undefined);
    const ctx = context({ activeThreadId: "active-thread", openSideChat });

    await ctx.execute("btw", "");

    expect(openSideChat).toHaveBeenCalledWith("active-thread");
  });

  it("rejects /rollback without an active thread", async () => {
    const ctx = context({ activeThreadId: null });

    await ctx.execute("rollback", "");

    expect(ctx.threadCommands.rollbackThread).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("No active thread to roll back.");
  });

  it.each([
    { otherTitle: "Alpha", archiveCalls: [["thread-beta", undefined, undefined]], messages: [] },
    { otherTitle: "Beta thread", archiveCalls: [], messages: [expect.stringContaining("Multiple matching threads:")] },
  ])("archives a quoted title only when it is unambiguous (other title=$otherTitle)", async ({ otherTitle, archiveCalls, messages }) => {
    const ctx = context({
      listedThreads: [thread({ id: "thread-alpha", name: otherTitle }), thread({ id: "thread-beta", name: "Beta thread" })],
    });

    await ctx.execute("archive", '"Beta thread"');

    expect(vi.mocked(ctx.threadCommands.archiveThread).mock.calls).toEqual(archiveCalls);
    expect(vi.mocked(ctx.addSystemMessage).mock.calls.flat()).toEqual(messages);
    expect(ctx.submission.adoptPanelTarget).not.toHaveBeenCalled();
  });

  it("adopts the panel target only when archiving the active thread is published", async () => {
    const archived = deferred<void>();
    const archiveThread = vi.fn<SlashCommandExecutionContext["threadCommands"]["archiveThread"]>(() => archived.promise);
    const ctx = context();
    ctx.threadCommands.archiveThread = archiveThread;

    const archiving = ctx.execute("archive", '"Current"');

    expect(archiveThread).toHaveBeenCalledWith("thread-1", undefined, expect.any(Function));
    expect(ctx.submission.adoptPanelTarget).not.toHaveBeenCalled();
    const afterArchive = archiveThread.mock.calls[0]?.[2];
    if (!afterArchive) throw new Error("Expected archive publication callback");
    afterArchive();
    expect(ctx.submission.adoptPanelTarget).toHaveBeenCalledExactlyOnceWith(null);
    archived.resolve(undefined);
    await archiving;
    expect(ctx.submission.adoptPanelTarget).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("trims /rename names before saving", async () => {
    const ctx = context({
      listedThreads: [thread({ id: "thread-beta", name: "Beta thread" })],
    });

    await ctx.execute("rename", '"Beta thread"   New Beta Name   ');

    expect(ctx.threadCommands.renameThread).toHaveBeenCalledWith("thread-beta", "New Beta Name");
  });
});
