// @vitest-environment jsdom

import { FileView } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import type { TurnStartParams } from "../../../../../src/generated/app-server/v2/TurnStartParams";
import { notices } from "../../../../mocks/obsidian";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../../support/app-server-records";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { changeInputValue } from "../../../../support/dom";
import { markdownFileFixture } from "../../../../support/vault-file";
import { planDialogueFixture } from "../../support/dialogue";
import { sessionFixture } from "../../support/state";
import { transcriptFromItems } from "../../support/transcript";
import {
  chatHost,
  composerElement,
  connectedClient,
  connectionMockState,
  expectRequestTimes,
  openedChatView,
  type RequestHandlers,
  requiredButton,
  resumedThread,
  setupViewConnectionHarness,
  submitComposerByEnter,
  threadFixture,
} from "../view-connection-harness";

describe("chat submissions", () => {
  setupViewConnectionHarness();

  async function implementPlanWithConcurrentDraft(start: RequestHandlers[string]) {
    const settings = deferred<unknown>();
    const turn = appServerCompletedTurnFixture([{ type: "plan", id: "plan", text: "A plan" }]);
    const client = connectedClient({
      "thread/resume": vi.fn().mockResolvedValue({
        ...resumedThread("thread-1"),
        model: "gpt-test",
        collaborationMode: { mode: "plan", settings: { model: "gpt-test", reasoning_effort: null, developer_instructions: null } },
        initialTurnsPage: { data: [turn], nextCursor: null, backwardsCursor: null },
      }),
      "thread/settings/update": vi.fn(() => settings.promise),
      "turn/start": start,
    });
    const view = await openedChatView(client, { host: chatHost({ settings: { referenceActiveNoteOnSend: true } }) });
    const note = markdownFileFixture("Alpha.md");
    const noteView = Object.assign(Object.create(FileView.prototype) as FileView, { file: note });
    vi.mocked(view.app.workspace.getActiveFile).mockReturnValue(note);
    vi.mocked(view.app.vault.getFileByPath).mockImplementation((path) => (path === note.path ? note : null));
    view.app.workspace.iterateAllLeaves = (visit) => {
      visit(Object.assign(Object.create(view.leaf) as typeof view.leaf, { view: noteView }));
    };
    await view.surface.activateThread("thread-1", { focus: false });
    view.surface.setComposerText("Another message");
    requiredButton(view.containerEl, '[aria-label="Implement plan"]').click();
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/settings/update", 1));

    await submitComposerByEnter(view);
    expect(start).not.toHaveBeenCalled();
    expect(composerElement(view).value).toBe("Another message");
    settings.resolve({});
    connectionMockState().onNotification?.({
      method: "thread/settings/updated",
      params: {
        threadId: "thread-1",
        threadSettings: {
          disabledPluginIds: [],
          environments: null,
          cwd: "/vault",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "readOnly", networkAccess: false },
          model: "gpt-test",
          modelProvider: "openai",
          serviceTier: null,
          approvalPolicy: "on-request",
          effort: null,
          summary: null,
          collaborationMode: { mode: "default", settings: { model: "gpt-test", reasoning_effort: null, developer_instructions: null } },
          activePermissionProfile: null,
          multiAgentMode: "explicitRequestOnly",
          personality: null,
        },
      },
    });
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      threadId: "thread-1",
      input: [{ type: "text", text: "Please implement this plan." }],
    });
    expect(start.mock.calls[0]?.[0]).toHaveProperty("additionalContext", {});
    return view;
  }

  it("sends the displayed plan without the competing draft or active note", async () => {
    const start = vi.fn().mockResolvedValue({ turn: { id: "next-turn" } });
    const view = await implementPlanWithConcurrentDraft(start);
    await waitForAsyncWork(() => expect(view.surface.openPanelSnapshot().turnBusy).toBe(true));
    expect(composerElement(view).value).toBe("Another message");
  });

  it("can submit the draft with its active note after the plan turn fails", async () => {
    const start = vi
      .fn()
      .mockRejectedValueOnce(new Error("turn rejected"))
      .mockResolvedValue({ turn: { id: "retry" } });
    const view = await implementPlanWithConcurrentDraft(start);
    await vi.waitFor(() => expect(view.containerEl.textContent).toContain("turn rejected"));
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start.mock.calls[1]?.[0]).toMatchObject({ input: [{ type: "text", text: "Another message" }] });
    expect(JSON.stringify(start.mock.calls[1]?.[0]?.additionalContext)).toContain("Alpha.md");
  });

  it("keeps a fork's plan and edited draft available when reconnecting fails", async () => {
    const client = connectedClient();
    const view = await openedChatView(client);
    await view.surface.connect();
    await view.surface.applyForkDraft({
      draft: { kind: "persistent", sourceThreadId: "source", boundary: { kind: "through-turn", turnId: "turn" } },
      runtime: sessionFixture({ runtime: { active: { collaborationMode: "plan" } } }).context.runtime,
      display: {
        history: transcriptFromItems([planDialogueFixture("p1", "Forked plan", { turnId: "turn" })]),
      },
    });
    view.surface.setComposerText("My draft");
    connectionMockState().onExit?.();
    connectionMockState().client = null;

    const implement = () => requiredButton(view.containerEl, '[aria-label="Implement plan"]');
    implement().click();
    await vi.waitFor(() => expect(notices).toContain("Codex app-server connection failed."));
    expect(composerElement(view).value).toBe("My draft");
    expect(composerElement(view).readOnly).toBe(false);
    changeInputValue(composerElement(view), "Revised draft");
    expect(implement().disabled).toBe(false);
    expectRequestTimes(client, "thread/fork", 0);
    expectRequestTimes(client, "thread/settings/update", 0);
    expectRequestTimes(client, "turn/start", 0);

    connectionMockState().client = client;
    implement().click();
    await vi.waitFor(() => expectRequestTimes(client, "turn/start", 1));
    expect(client.request).toHaveBeenCalledWith(
      "turn/start",
      expect.objectContaining({
        threadId: "thread-forked",
        input: [expect.objectContaining({ text: "Please implement this plan." })],
      }),
    );
    expect(composerElement(view).value).toBe("Revised draft");
  });

  it("sends the vault-relative reference and keeps it on the same prompt when the panel reconnects", async () => {
    const listTurns = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const client = connectedClient({
      "thread/turns/list": listTurns,
      "thread/resume": vi
        .fn()
        .mockResolvedValueOnce(resumedThread("thread-1"))
        .mockResolvedValueOnce(resumedThread("thread-1"))
        .mockResolvedValue(resumedThread("another-thread")),
    });
    const view = await openedChatView(client);
    const active = markdownFileFixture("topics/Source.md");
    const rootTarget = markdownFileFixture("Target.md");
    const nearbyTarget = markdownFileFixture("topics/Target.md");
    vi.mocked(view.app.workspace.getActiveFile).mockReturnValue(active);
    vi.mocked(view.app.metadataCache.getFirstLinkpathDest).mockImplementation((target, source) => {
      if (target !== "Target") return null;
      return source === "" ? rootTarget : nearbyTarget;
    });
    await view.surface.activateThread("thread-1");
    view.surface.setComposerText("Inspect [[Target]]");
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => expectRequestTimes(client, "turn/start", 1));
    const params = client.requestHandlers["turn/start"]?.mock.calls[0]?.[0] as TurnStartParams;
    expect(params).toMatchObject({ input: [{ type: "text", text: "Inspect [[Target]]" }] });
    expect(Object.values(params.additionalContext ?? {})).toContainEqual(
      expect.objectContaining({ value: expect.stringContaining("[[Target]] -> Target.md") }),
    );
    const details = () => view.containerEl.querySelector(".codex-panel__context-items");
    await waitForAsyncWork(() => expect(details()?.textContent).toContain("Target.md"));
    const completed = appServerCompletedTurnFixture(
      [appServerUserMessageFixture("saved-prompt", "Inspect [[Target]]", { clientId: params.clientUserMessageId ?? null })],
      { id: "turn-1" },
    );
    connectionMockState().onNotification?.({ method: "turn/completed", params: { threadId: "thread-1", turn: completed } });
    const newest = appServerCompletedTurnFixture(
      [appServerUserMessageFixture("plain-prompt", "Inspect [[Target]]"), appServerAgentMessageFixture("answer", "Server history loaded")],
      { id: "turn-2" },
    );
    listTurns
      .mockResolvedValueOnce({ data: [newest], nextCursor: "older" })
      .mockResolvedValueOnce({ data: [completed], nextCursor: null })
      .mockResolvedValue({ data: [newest, completed], nextCursor: null });
    view.surface.setComposerText("/reconnect");
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Server history loaded"));
    expect(details()).toBeNull();
    requiredButton(view.containerEl, ".codex-panel__history-bar button").click();
    const promptRows = () => [...view.containerEl.querySelectorAll(".codex-panel__stream-item--user")];
    await waitForAsyncWork(() => expect(promptRows()).toHaveLength(2));
    expect(promptRows().map((row) => row.querySelector(".codex-panel__context-items")?.textContent)).toEqual([
      expect.stringContaining("Target.md"),
      undefined,
    ]);
    await view.surface.activateThread("another-thread");
    await waitForAsyncWork(() => expect(promptRows()).toHaveLength(2));
    expect(details()).toBeNull();
  });

  it("shows a referenced thread's history error without starting a turn", async () => {
    const client = connectedClient({
      "thread/list": vi.fn().mockResolvedValue({ data: [{ ...threadFixture("thread-2"), name: "Other" }], nextCursor: null }),
      "thread/turns/list": vi.fn().mockRejectedValue(new Error("history unavailable")),
    });
    const view = await openedChatView(client);
    await view.surface.connect();
    view.surface.setComposerText("/refer Other summarize");
    await submitComposerByEnter(view);
    await vi.waitFor(() => expect(view.containerEl.textContent).toContain("history unavailable"));
    expect(client.request).toHaveBeenCalledWith("thread/turns/list", expect.objectContaining({ threadId: "thread-2" }));
    expectRequestTimes(client, "turn/start", 0);
  });
});
