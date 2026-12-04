// @vitest-environment jsdom

import { Component, MarkdownRenderer } from "obsidian";
import { act } from "preact/test-utils";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createChatSessionActor } from "../../../../../../src/features/chat/application/state/actor";
import type { ThreadStreamItem } from "../../../../../../src/features/chat/domain/thread-stream/items";
import { createChatThreadStreamDependencies } from "../../../../../../src/features/chat/host/thread-stream/context.obsidian";
import {
  renderStreamMarkdown,
  ThreadStreamMarkdownRenderer,
} from "../../../../../../src/features/chat/host/thread-stream/markdown-renderer.obsidian";
import { deferred } from "../../../../../support/async";
import { textContents, topLevelDetailsSummaries } from "../../../../../support/dom";
import { expectPresent } from "../../../../../support/expect-present";
import { assistantDialogueFixture, planDialogueFixture, userDialogueFixture } from "../../../support/dialogue";
import { sessionFixture } from "../../../support/state";
import { projectThreadStream, serverRequestActionsFixture, threadStreamActionsFixture } from "../../../support/thread-stream-dependencies";
import { transcriptFromItems } from "../../../support/transcript";
import { commandItemFixture } from "./fixtures";
import { setupThreadStreamRendering } from "./setup";

setupThreadStreamRendering();

import {
  actEvent,
  projectedThreadStream,
  renderThreadStreamBlockElement,
  renderThreadStreamBlocksInAct,
  unmountUiRootInAct,
  withStreamItemContentScrollHeight,
} from "./test-helpers";

describe("panel thread stream rendering and action menu", () => {
  it("retains the user message across acknowledgement while inserting completed work between messages", () => {
    const parent = document.createElement("div");

    renderThreadStreamBlocksInAct(
      parent,
      projectedThreadStream({
        items: [
          userDialogueFixture("local-user", "do it", { clientId: "prompt-client", turnId: "t1" }),
          {
            id: "a1",
            kind: "dialogue",
            role: "assistant",
            text: "done",
            turnId: "t1",
            dialogueKind: "assistantResponse",
            dialogueState: "completed",
          },
        ],
      }),
    );
    const userNode = expectPresent(parent.querySelector(".codex-panel__stream-item"));
    renderThreadStreamBlocksInAct(
      parent,
      projectedThreadStream({
        items: [
          userDialogueFixture("server-user", "do it", { clientId: "prompt-client", turnId: "t1" }),
          {
            id: "hook-1",
            kind: "hook",
            role: "tool",
            text: "userPromptSubmit: Saving jj baseline",
            toolName: "hook",
            turnId: "t1",
            statusLabel: "Completed",
          },
          {
            id: "a1",
            kind: "dialogue",
            role: "assistant",
            text: "done",
            turnId: "t1",
            dialogueKind: "assistantResponse",
            dialogueState: "completed",
          },
        ],
      }),
    );

    expect(parent.querySelector(".codex-panel__stream-item")).toBe(userNode);
    expect(textContents(parent, "[data-codex-panel-block-key]")).toEqual([
      expect.stringContaining("do it"),
      expect.stringContaining("Work details"),
      expect.stringContaining("done"),
    ]);
    const activitySummary = parent.querySelector<HTMLElement>(".codex-panel__activity-group summary");
    expect(activitySummary?.textContent).toBe("Work details");
    expect(activitySummary?.tabIndex).toBe(-1);
    unmountUiRootInAct(parent);
  });

  it("renders multiline review facts in one disclosure", () => {
    const { blocks, context } = projectedThreadStream({
      items: [
        {
          reviewKind: "automaticResult",
          id: "review-1",
          kind: "reviewResult",
          role: "tool",
          text: "Auto-review approved: apply patch (2 files)",
          turnId: "turn",
          executionState: "completed",
          review: {
            auditFacts: [
              { key: "status", value: "approved" },
              { key: "action", value: "apply patch" },
              { key: "files", value: "src/shared/ui/detail-view.ts\nsrc/shared/ui/thread-stream.ts" },
            ],
          },
        },
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.classList.contains("codex-panel__execution--completed")).toBe(true);
    expect(textContents(element, "details summary")).toEqual(["auto-review"]);
    expect(textContents(element, ".codex-panel__meta-grid dt")).toEqual(["status", "action", "files"]);
    expect(textContents(element, ".codex-panel__meta-grid dd")).toEqual([
      "approved",
      "apply patch",
      "src/shared/ui/detail-view.ts\nsrc/shared/ui/thread-stream.ts",
    ]);
  });

  it("renders structured system result details as visible selectable meta rows", () => {
    const { blocks, context } = projectedThreadStream({
      items: [
        {
          id: "system-help",
          kind: "system",
          role: "system",
          text: "Available slash commands",
          noticeSections: [
            {
              title: "Thread",
              auditFacts: [
                { key: "/help", value: "Show available Codex slash commands." },
                { key: "/resume [thread]", value: "Resume a recent Codex thread." },
              ],
            },
            {
              title: "Runtime",
              auditFacts: [{ key: "/doctor", value: "Show Codex CLI and Codex App Server diagnostics." }],
            },
          ],
        },
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.classList.contains("codex-panel__stream-item--system")).toBe(true);
    expect(element.querySelector(".codex-panel__stream-item-content")?.textContent).toBe("Available slash commands");
    expect(element.querySelector("details")).toBeNull();
    expect(element.querySelector(".codex-panel__output-title")).toBeNull();
    expect(element.querySelector(".codex-panel__meta-grid")).toBeNull();
    expect(element.querySelectorAll(".codex-panel__system-result-grid")).toHaveLength(1);
    expect(textContents(element, ".codex-panel__system-result-heading")).toEqual(["Thread", "Runtime"]);
    expect(element.querySelector(".codex-panel__system-result-grid")?.textContent).toContain("/helpShow available Codex slash commands.");
    expect(element.querySelector(".codex-panel__system-result-grid")?.textContent).toContain(
      "/resume [thread]Resume a recent Codex thread.",
    );
    expect(element.querySelector(".codex-panel__system-result-grid")?.textContent).toContain(
      "/doctorShow Codex CLI and Codex App Server diagnostics.",
    );
  });

  it("renders goal events as collapsed tool-like thread stream items", () => {
    const { blocks, context } = projectedThreadStream({
      items: [
        {
          id: "goal-1",
          kind: "goal",
          role: "tool",
          text: "set: Ship the feature",
          action: "set",
          objective: "Ship the feature",
        },
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.classList.contains("codex-panel__stream-item--tool")).toBe(true);
    expect(element.querySelector(".codex-panel__detail-label")?.textContent).toBe("goal");
    expect(element.querySelector(".codex-panel__stream-summary")?.textContent).toBe("set: Ship the feature");
    expect(element.querySelector("details")?.open).toBe(false);
    expect(element.querySelector(".codex-panel__meta-grid")?.textContent).toContain("actionset");
    expect(element.querySelector(".codex-panel__output-title")?.textContent).toBe("Objective");
    expect(element.querySelector("pre")?.textContent).toBe("Ship the feature");
  });

  it("renders rollback only for the eligible user dialogue", () => {
    const { parent, actions } = renderConversation([
      userDialogueFixture("u1", "older", { turnId: "turn-1" }),
      assistantDialogueFixture("a1", "older answer", { turnId: "turn-1" }),
      userDialogueFixture("u2", "latest", { turnId: "turn-2" }),
    ]);
    const buttons = parent.querySelectorAll<HTMLButtonElement>('[aria-label="Roll back latest turn"]');
    expect(buttons).toHaveLength(1);
    const button = expectPresent(buttons[0]);
    expect(button.closest("[data-codex-panel-block-key]")?.getAttribute("data-codex-panel-block-key")).toBe("item:u2");
    button.click();
    expect(actions.rollbackThread).toHaveBeenCalledExactlyOnceWith("thread");
  });

  it("expands assistant fork actions in the copy region and dispatches both fork choices", () => {
    const { parent, render, actions } = renderConversation([assistantDialogueFixture("a1", "answer", { turnId: "turn-1" })]);
    const button = (label: string) => expectPresent(parent.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`));
    const openMenu = () => {
      button("Fork from here").click();
      render();
    };
    expect(parent.querySelector('[aria-label="Copy message"]')).not.toBeNull();
    openMenu();
    expect(parent.querySelector('[aria-label="Copy message"]')).toBeNull();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    render();
    expect(parent.querySelector('[aria-label="Fork and archive"]')).toBeNull();
    openMenu();
    button("Fork").click();
    expect(actions.forkThreadFromTurn).toHaveBeenCalledExactlyOnceWith("thread", "turn-1", false);
    render();
    openMenu();
    button("Fork and archive").click();
    expect(actions.forkThreadFromTurn).toHaveBeenLastCalledWith("thread", "turn-1", true);
  });

  it.each(["response", "plan"] as const)("keeps a streaming %s inert and renders Obsidian links after completion", async (kind) => {
    const parent = document.createElement("div");
    const markdown = "**Answer** [[Note]]";
    // The host owns wiki-link resolution. Supply its rendered link at the Obsidian API boundary.
    const hostRender = vi.spyOn(MarkdownRenderer, "render").mockImplementationOnce((_app, body, element) => {
      expect(body).toBe(markdown);
      element.createEl("a", { text: "Note", attr: { href: "Note.md" } });
      return Promise.resolve();
    });
    onTestFinished(() => hostRender.mockRestore());
    const renderer = markdownRendererFixture();
    const render = (item: ThreadStreamItem, activeTurnId: string | null) =>
      renderThreadStreamBlocksInAct(
        parent,
        projectedThreadStream({
          items: [item],
          activeTurnId,
          renderStreamMarkdown,
          renderObsidianMarkdown: (element, body) => renderer.renderObsidianMarkdown(element, body),
        }),
      );
    const item =
      kind === "plan"
        ? planDialogueFixture("a1", markdown, { turnId: "turn" })
        : assistantDialogueFixture("a1", markdown, { turnId: "turn" });
    render(
      { ...item, text: kind === "plan" ? `<proposed_plan>\n${markdown}\n</proposed_plan>` : markdown, dialogueState: "streaming" },
      "turn",
    );
    const content = () => expectPresent(parent.querySelector(".codex-panel__stream-item-content"));
    expect(content().querySelector("a")).toBeNull();
    expect(content().textContent).toBe(kind === "plan" ? markdown : "Answer [[Note]]");
    expect(content().querySelector("strong")?.textContent).toBe(kind === "plan" ? undefined : "Answer");
    expect(parent.querySelector('[aria-label="Copy message"]')).toBeNull();
    render(item, "turn");
    await vi.waitFor(() => expect(content().querySelector("a")?.getAttribute("href")).toBe("Note.md"));
    expect(parent.querySelector('[aria-label="Copy message"]')).toBeNull();
    render(item, null);
    expect(parent.querySelector('[aria-label="Copy message"]')).not.toBeNull();
  });

  it("keeps the last rendered message while edits render and ignores a late result for an older edit", async () => {
    const parent = document.createElement("div");
    const slow = deferred<void>();
    const liveChildren = new Set<string>();
    const renderMarkdown = vi.spyOn(MarkdownRenderer, "render").mockImplementation(async (_app, text, element, _source, owner) => {
      const child = owner.addChild(new Component());
      liveChildren.add(text);
      child.register(() => {
        liveChildren.delete(text);
      });
      if (text === "second") await slow.promise;
      element.textContent = text;
    });
    onTestFinished(() => renderMarkdown.mockRestore());
    const renderer = markdownRendererFixture();
    const render = (text: string) =>
      renderThreadStreamBlocksInAct(
        parent,
        projectedThreadStream({
          items: [assistantDialogueFixture("a1", text, { turnId: "turn-1" })],
          renderObsidianMarkdown: (element, body) => renderer.renderObsidianMarkdown(element, body),
        }),
      );
    const content = () => parent.querySelector(".codex-panel__stream-item-content")?.textContent;
    render("first");
    await vi.waitFor(() => expect(content()).toBe("first"));
    render("second");
    expect(content()).toBe("first");
    render("latest");
    await vi.waitFor(() => expect(content()).toBe("latest"));
    slow.resolve();
    // Flush the host render and its continuation before checking the final DOM.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(content()).toBe("latest");
    expect([...liveChildren]).toEqual(["latest"]);
    unmountUiRootInAct(parent);
    expect(liveChildren.size).toBe(0);
  });

  it("copies the full collapsed prompt and assistant Markdown, and offers no copy action on tool output", () => {
    withStreamItemContentScrollHeight(500, () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
      const { parent, render } = renderConversation([
        userDialogueFixture("u1", "visible text", { copyText: "full copied text", turnId: "turn-1" }),
        { id: "tool", kind: "tool", role: "tool", text: "tool summary", turnId: "turn-1", toolName: "web search" },
        assistantDialogueFixture("a1", "# Answer", { turnId: "turn-1" }),
      ]);
      const content = () => parent.querySelector<HTMLElement>(".codex-panel__stream-item-content");
      const details = () => parent.querySelector<HTMLDetailsElement>(".codex-panel__stream-item-collapse-details");

      expect(content()?.classList.contains("codex-panel__stream-item-content--collapsed")).toBe(true);
      expect(details()?.hidden).toBe(false);
      expect(details()?.querySelector("summary")?.textContent).toBe("Show more");

      const showMore = expectPresent(details());
      actEvent(() => {
        showMore.open = true;
        showMore.dispatchEvent(new Event("toggle"));
      });
      render();
      expect(content()?.classList.contains("codex-panel__stream-item-content--collapsed")).toBe(false);
      expect(details()?.hidden).toBe(true);

      void act(() => {
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      });
      render();
      expect(content()?.classList.contains("codex-panel__stream-item-content--collapsed")).toBe(true);
      expect(details()?.hidden).toBe(false);

      const buttons = parent.querySelectorAll<HTMLButtonElement>('[aria-label="Copy message"]');
      expect(buttons).toHaveLength(2);
      for (const button of buttons) button.click();
      expect(writeText.mock.calls).toEqual([["full copied text"], ["# Answer"]]);
      unmountUiRootInAct(parent);
      parent.remove();
    });
  });

  it("does not show the collapse control for short user dialogues or assistant dialogues", () => {
    withStreamItemContentScrollHeight(120, () => {
      const { blocks: shortUserBlocks, context: shortUserContext } = projectedThreadStream({
        items: [userDialogueFixture("u1", "short", { turnId: "turn-1" })],
      });
      const shortUser = renderThreadStreamBlockElement(expectPresent(shortUserBlocks[0]), shortUserContext);

      expect(shortUser.querySelector<HTMLDetailsElement>(".codex-panel__stream-item-collapse-details")?.hidden).toBe(true);
    });

    withStreamItemContentScrollHeight(500, () => {
      const { blocks: assistantBlocks, context: assistantContext } = projectedThreadStream({
        items: [assistantDialogueFixture("a1", "long", { turnId: "turn-1" })],
      });
      const assistant = renderThreadStreamBlockElement(expectPresent(assistantBlocks[0]), assistantContext);

      expect(assistant.querySelector(".codex-panel__stream-item-collapse-details")).toBeNull();
    });
  });

  it("renders command items as a compact summary with output behind details", () => {
    const { blocks, context } = projectedThreadStream({
      activeTurnId: "turn",
      items: [
        commandItemFixture({
          statusLabel: "Failed",
          exitCode: 1,
          resultLabel: "exit 1",
          output: "stderr details",
        }),
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.querySelector(".codex-panel__stream-summary")?.textContent).toBe("npm run check (exit 1)");
    expect(element.querySelector(".codex-panel__stream-summary")?.getAttribute("title")).toBeNull();
    expect(topLevelDetailsSummaries(element)).toEqual(["command"]);
    expect(textContents(element, "details summary")).toEqual(["command"]);
    expect(element.textContent).not.toContain("Details");
    expect(textContents(element, ".codex-panel__output-title")).toEqual(["Output"]);
    expect(element.querySelector(".codex-panel__output pre")?.textContent).toBe("stderr details");
    expect(element.querySelector("details")?.hasAttribute("open")).toBe(false);
  });

  it("omits command exit and duration rows while they are unavailable", () => {
    const { blocks, context } = projectedThreadStream({
      activeTurnId: "turn",
      items: [
        commandItemFixture({
          statusLabel: "Running",
          output: "",
        }),
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);
    const metaText = element.querySelector(".codex-panel__meta-grid")?.textContent ?? "";

    expect(metaText).toContain("commandnpm run check");
    expect(metaText).toContain("statusRunning");
    expect(metaText).not.toContain("exit");
    expect(metaText).not.toContain("duration");
    expect(metaText).not.toContain("undefined");
  });

  it("derives command summaries from semantic targets instead of command text", () => {
    const { blocks, context } = projectedThreadStream({
      activeTurnId: "turn",
      items: [
        commandItemFixture({
          commandTarget: { kind: "search", query: "semantic target", path: "/vault/src" },
          command: "different raw command",
          statusLabel: "Completed",
          output: "results",
        }),
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.querySelector(".codex-panel__stream-summary")?.textContent).toBe('"semantic target" in src');
  });

  it("renders file diffs inside a single file change details block", () => {
    const { blocks, context } = projectedThreadStream({
      activeTurnId: "turn",
      workspaceRoot: "/vault/project",
      items: [
        {
          id: "patch-1",
          kind: "fileChange",
          role: "tool",
          turnId: "turn",
          statusLabel: "Completed",
          changes: [{ kind: "update", path: "/vault/project/src/main.ts", diff: "@@\n-old\n+new" }],
          output: "patch applied",
        },
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.querySelector(".codex-panel__stream-summary")?.textContent).toBe("src/main.ts");
    expect(topLevelDetailsSummaries(element)).toEqual(["file change"]);
    expect(textContents(element, "details summary")).toEqual(["file change"]);
    expect(element.textContent).not.toContain("Details");
    expect(textContents(element, ".codex-panel__output-title")).toEqual(["update src/main.ts", "Patch output"]);
  });

  it("renders the edited files footer with an open diff action when aggregated turn diff exists", () => {
    const openTurnDiff = vi.fn();
    const input = {
      workspaceRoot: "/vault/project",
      items: [
        assistantDialogueFixture("draft", "Work in progress", { turnId: "turn" }),
        {
          id: "patch-1",
          kind: "fileChange",
          role: "tool",
          turnId: "turn",
          statusLabel: "Completed",
          changes: [{ kind: "update", path: "/vault/project/src/main.ts", diff: "@@\n-old\n+new" }],
        },
        {
          id: "patch-2",
          kind: "fileChange",
          role: "tool",
          turnId: "turn",
          statusLabel: "Completed",
          changes: [
            { kind: "update", path: "/tmp/outside.txt", diff: "" },
            { kind: "update", path: "/vault/project/styles.css", diff: "" },
            { kind: "update", path: "/vault/project/src/main.ts", diff: "" },
          ],
        },
        assistantDialogueFixture("a1", "Done", { turnId: "turn" }),
      ] satisfies ThreadStreamItem[],
      turnDiffs: new Map([["turn", "diff --git a/src/main.ts b/src/main.ts\n@@\n-old\n+new"]]),
      openTurnDiff,
    };
    const { blocks, context } = projectedThreadStream(input);

    const assistant = renderThreadStreamBlockElement(expectPresent(blocks.find((block) => block.key === "item:a1")), context);
    const button = assistant.querySelector<HTMLButtonElement>(".codex-panel__open-turn-diff");
    const summary = assistant.querySelector<HTMLElement>(".codex-panel__edited-files summary");

    expect(assistant.querySelector(".codex-panel__edited-files")?.textContent).toContain("Edited 3 files");
    expect(summary?.tabIndex).toBe(-1);
    expect(button?.getAttribute("aria-label")).toBe("View diff");
    expect(button?.tabIndex).toBe(0);
    expect(button?.textContent).toContain("View diff");
    button?.click();
    expect(openTurnDiff).toHaveBeenCalledWith({
      threadId: "thread",
      turnId: "turn",
      files: ["/tmp/outside.txt", "src/main.ts", "styles.css"],
      diff: "diff --git a/src/main.ts b/src/main.ts\n@@\n-old\n+new",
    });

    const withoutDiff = projectedThreadStream({ ...input, turnDiffs: new Map() });
    const withoutDiffElement = renderThreadStreamBlockElement(
      expectPresent(withoutDiff.blocks.find((block) => block.key === "item:a1")),
      withoutDiff.context,
    );
    expect(withoutDiffElement.querySelector(".codex-panel__edited-files")?.textContent).toContain("Edited 3 files");
    expect(withoutDiffElement.querySelector(".codex-panel__open-turn-diff")).toBeNull();
  });

  it("combines file references and web attachments in collapsed user dialogue context", () => {
    const { blocks, context } = projectedThreadStream({
      items: [
        userDialogueFixture("u1", "https://example.com/ summarize this", {
          copyText: "https://example.com/ summarize this",
          referencedFiles: [{ name: "Alpha", path: "thoughts/Alpha.md" }],
          contextAttachments: [{ label: "Web page", detail: "https://example.com/" }],
        }),
      ],
    });

    const user = renderThreadStreamBlockElement(expectPresent(blocks.find((block) => block.key === "item:u1")), context);
    const summary = user.querySelector<HTMLElement>(".codex-panel__context-items summary");

    expect(summary?.textContent).toBe("Context · 2 items");
    expect(summary?.tabIndex).toBe(-1);
    expect(user.querySelector(".codex-panel__context-items details")?.hasAttribute("open")).toBe(false);
    expect(user.querySelector(".codex-panel__context-items")?.textContent).toContain("Alpha");
    expect(user.querySelector(".codex-panel__context-items")?.textContent).toContain("thoughts/Alpha.md");
    expect(user.querySelector(".codex-panel__context-items")?.textContent).toContain("Web page");
    expect(user.querySelector(".codex-panel__context-items")?.textContent).toContain("https://example.com/");
  });
});

function renderConversation(items: ThreadStreamItem[]) {
  const sessionActor = createChatSessionActor(
    sessionFixture({ activeThread: { id: "thread" }, threadStream: { history: transcriptFromItems(items) } }),
  );
  const owner = new Component();
  owner.load();
  onTestFinished(() => {
    sessionActor.stop();
    owner.unload();
  });
  const actions = threadStreamActionsFixture();
  const dependencies = createChatThreadStreamDependencies({
    app: {} as never,
    owner,
    vaultPath: "/vault",
    panelId: "panel",
    sessionActor,
    actions,
    loadOlderTurns: () => {},
    requests: { actions: serverRequestActionsFixture(), consumeAutoFocus: () => false },
  });
  const parent = document.createElement("div");
  const render = () => renderThreadStreamBlocksInAct(parent, projectThreadStream(sessionActor.getSnapshot(), dependencies));
  render();
  return { parent, render, actions };
}

function markdownRendererFixture() {
  const owner = new Component();
  owner.load();
  onTestFinished(() => {
    owner.unload();
  });
  return new ThreadStreamMarkdownRenderer({
    app: {} as never,
    owner,
    vaultPath: "/vault",
    openThread: vi.fn(),
  });
}
