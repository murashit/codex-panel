// @vitest-environment jsdom

import * as fc from "fast-check";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EphemeralStructuredTurnRunner } from "../../../src/app-server/services/ephemeral-structured-turn";
import { generateSelectionRewrite } from "../../../src/features/selection-rewrite/app-server-adapter";
import { buildSelectionDiffLines } from "../../../src/features/selection-rewrite/diff";
import {
  openSelectionRewritePopover,
  type SelectionRewritePopoverHandle,
  type SelectionRewritePopoverOptions,
} from "../../../src/features/selection-rewrite/popover.dom";
import {
  type GenerateSelectionRewrite,
  SelectionRewriteOutputError,
  type SelectionRewritePortRequest,
} from "../../../src/features/selection-rewrite/port";
import { positionSelectionRewritePopover } from "../../../src/features/selection-rewrite/position.dom";
import type { SelectionRewriteInput } from "../../../src/features/selection-rewrite/prompt";
import { buildSelectionRewritePrompt } from "../../../src/features/selection-rewrite/prompt";
import { structuredTurnServer } from "../../app-server/services/structured-turn-server";
import { appServerAgentMessageFixture, appServerCompletedTurnFixture } from "../../support/app-server-records";
import { deferred } from "../../support/async";
import { changeInputValue, installObsidianDomShims, popoutWindow } from "../../support/dom";

const selectionRewriteGenerate = vi.fn<GenerateSelectionRewrite>();

installObsidianDomShims();

beforeEach(() => {
  document.body.replaceChildren();
  selectionRewriteGenerate.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("selection rewrite prompt", () => {
  it("bounds note context when the selection itself is larger than the context budget", () => {
    const originalText = "S".repeat(25_000);
    const prompt = buildSelectionRewritePrompt(
      rewriteInput({
        originalText,
        noteText: `${"a".repeat(100)}${originalText}${"z".repeat(100)}`,
        targetRange: { from: { line: 0, ch: 100 }, to: { line: 0, ch: 25_100 } },
        selectionOffsets: { from: 100, to: 25_100 },
      }),
      "Make it clearer.",
    );
    const context = prompt.match(/Current note context:\n```text\n([\s\S]*?)\n```\n\nReminder:/u)?.[1];

    expect(context).toBeDefined();
    expect(context?.length).toBeLessThanOrEqual(20_000);
    expect(context).toContain("S".repeat(100));
    expect(prompt).toContain(`Selected text:\n\`\`\`text\n${originalText}\n\`\`\``);
  });

  it("uses fences that cannot be closed by note code blocks", () => {
    const prompt = buildSelectionRewritePrompt(
      rewriteInput({
        originalText: "```ts\nconst value = 1;\n```",
        noteText: "````markdown\n```ts\nconst value = 1;\n```\n````",
        targetRange: { from: { line: 1, ch: 0 }, to: { line: 3, ch: 3 } },
        selectionOffsets: { from: 13, to: 39 },
      }),
      "Make it clearer.",
    );

    expect(prompt).toContain("````text\n```ts");
    expect(prompt).toContain("`````text\n````markdown");
  });

  it("keeps the selected text in bounded note context regardless of its position", () => {
    const lengths = fc.oneof(
      fc.tuple(fc.integer({ min: 0, max: 20_000 }), fc.integer({ min: 20_000, max: 30_000 })),
      fc.tuple(fc.integer({ min: 20_000, max: 30_000 }), fc.integer({ min: 0, max: 20_000 })),
    );
    fc.assert(
      fc.property(lengths, ([before, after]) => {
        const selectedText = "SELECTED TEXT";
        const prompt = buildSelectionRewritePrompt(
          rewriteInput({
            noteText: `${"a".repeat(before)}${selectedText}${"z".repeat(after)}`,
            originalText: selectedText,
            targetRange: { from: { line: 0, ch: before }, to: { line: 0, ch: before + selectedText.length } },
            selectionOffsets: { from: before, to: before + selectedText.length },
          }),
          "Make it clearer.",
        );
        const context = prompt.match(/Current note context:\n```text\n([\s\S]*?)\n```\n\nReminder:/u)?.[1];

        expect(context).toBeDefined();
        expect(context).toContain(selectedText);
        expect(context?.length).toBeLessThanOrEqual(20_000);
      }),
    );
  });
});

describe("selection rewrite diff", () => {
  it("preserves both sides of a line diff across varied selections", () => {
    const line = fc.constantFrom("", "alpha", "β", "日本語", "a b", "↵", "+++", "---");
    const text = fc
      .tuple(fc.array(line, { maxLength: 12 }), fc.constantFrom("\n", "\r\n"), fc.boolean())
      .map(([lines, separator, trailing]) => lines.join(separator) + (trailing ? separator : ""));
    const longEdit = (prefix: string) => ["same start", ...Array.from({ length: 320 }, (_, n) => `${prefix} ${n}`), "same end"].join("\n");

    fc.assert(
      fc.property(text, text, (original, replacement) => {
        const lines = buildSelectionDiffLines(original, replacement);
        const hadBreak = original.endsWith("\n");
        const hasBreak = replacement.endsWith("\n");
        const marker = hadBreak === hasBreak ? null : lines.pop();
        expect(marker).toEqual(hadBreak === hasBreak ? null : hadBreak ? { text: "-↵", kind: "removed" } : { text: "+↵", kind: "added" });
        const reconstruct = (side: "original" | "replacement") =>
          lines
            .filter((line) => line.kind !== (side === "original" ? "added" : "removed"))
            .map((line) => line.text.slice(1))
            .join("\n");
        expect(reconstruct("original")).toBe(original.replaceAll("\r\n", "\n").replace(/\n$/u, ""));
        expect(reconstruct("replacement")).toBe(replacement.replaceAll("\r\n", "\n").replace(/\n$/u, ""));
      }),
      {
        examples: [
          [`${longEdit("old")}\n\n`, `${longEdit("new")}\n`],
          ["same", "same\n"],
          ["same\n", "same"],
          ["\n", "\n\n"],
        ],
      },
    );
  });

  it("shows a removed empty line separately from the unchanged line above it", () => {
    expect(buildSelectionDiffLines("a\n\n", "a\n")).toEqual([
      { text: " a", kind: "context" },
      { text: "-", kind: "removed" },
    ]);
  });

  it.each([
    { original: "", replacement: "\n", row: { text: "+↵", kind: "added" } },
    { original: "\r\n", replacement: "", row: { text: "-↵", kind: "removed" } },
    { original: "", replacement: "text", row: { text: "+text", kind: "added" } },
  ])("shows only the changed row when replacing $original with $replacement", ({ original, replacement, row }) => {
    expect(buildSelectionDiffLines(original, replacement)).toEqual([row]);
  });

  it("shows a contiguous replacement between unchanged lines, with removals before additions", () => {
    const context = fc.array(fc.constantFrom("unchanged", "共通", "↵"), { maxLength: 8 });
    const block = fc.array(fc.constantFrom("alpha", "β", "日本語", "+++", "---"), { minLength: 1, maxLength: 8 });
    fc.assert(
      fc.property(context, block, block, context, (before, removed, added, after) => {
        const oldLines = removed.map((text) => `old ${text}`);
        const newLines = added.map((text) => `new ${text}`);
        const original = [...before, ...oldLines, ...after].join("\r\n");
        const replacement = [...before, ...newLines, ...after].join("\n");
        expect(buildSelectionDiffLines(original, replacement)).toEqual([
          ...before.map((text) => ({ kind: "context", text: ` ${text}` })),
          ...oldLines.map((text) => ({ kind: "removed", text: `-${text}` })),
          ...newLines.map((text) => ({ kind: "added", text: `+${text}` })),
          ...after.map((text) => ({ kind: "context", text: ` ${text}` })),
        ]);
      }),
    );
  });

  it("keeps accurate context for large selections with a small edit distance", () => {
    const commonBefore = Array.from({ length: 160 }, (_unused, index) => `common before ${String(index)}`);
    const commonAfter = Array.from({ length: 160 }, (_unused, index) => `common after ${String(index)}`);
    const originalText = ["same start", ...commonBefore, "old line", "shared middle", "old ending", ...commonAfter, "same end"].join("\n");
    const replacementText = ["same start", ...commonBefore, "new line", "shared middle", "new ending", ...commonAfter, "same end"].join(
      "\n",
    );

    const diff = buildSelectionDiffLines(originalText, replacementText)
      .map((line) => line.text)
      .join("\n");

    expect(diff).toContain("\n-old line\n+new line\n shared middle\n-old ending\n+new ending\n");
  });
});

describe("selection rewrite positioning", () => {
  it.each([
    { name: "below the selection when it fits", anchor: [100, 100, 20, 20], size: [200, 120], expected: [100, 128] },
    {
      name: "above the selection and inside the right edge near the viewport bottom",
      anchor: [window.innerWidth - 20, window.innerHeight - 30, 20, 20],
      size: [200, 120],
      expected: [window.innerWidth - 208, window.innerHeight - 158],
    },
    { name: "inside the left edge for an offscreen anchor", anchor: [-20, 100, 20, 20], size: [200, 120], expected: [8, 128] },
    {
      name: "at the minimum margin when the popover exceeds the viewport",
      anchor: [100, 100, 20, 20],
      size: [window.innerWidth + 100, window.innerHeight + 100],
      expected: [8, 8],
    },
  ])("places the popover $name from supplied geometry", ({ anchor, size, expected }) => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, size[0], size[1]));
    const rect = new DOMRect(anchor[0], anchor[1], anchor[2], anchor[3]);

    expect(positionSelectionRewritePopover(root, rect, 8)).toBe(true);
    expect(root.style.left).toBe(`${String(expected[0])}px`);
    expect(root.style.top).toBe(`${String(expected[1])}px`);
  });

  it("clamps against the pop-out window that contains the popover", () => {
    const popout = popoutWindow();
    Object.defineProperty(popout, "innerWidth", { value: 320, configurable: true });
    const root = popout.document.body.appendChild(popout.document.createElement("div"));
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 40));

    expect(positionSelectionRewritePopover(root, new DOMRect(300, 10, 10, 10), 8)).toBe(true);
    expect(root.style.left).toBe("192px");
  });
});

describe("selection rewrite app-server port", () => {
  it("streams the matching turn's progress and applies its final structured response", async () => {
    const server = structuredTurnServer();
    const onProgress = vi.fn<SelectionRewritePortRequest["onProgress"]>();
    const result = generateSelectionRewrite(server.run, {
      ...runOptions(),
      runtimeSettings: { rewriteSelectionModel: "gpt-5.4-mini", rewriteSelectionEffort: "minimal" },
      onProgress,
    });
    await server.structuredTurnStarted;
    expect(server.request).toHaveBeenCalledWith(
      "thread/start",
      expect.objectContaining({ serviceName: "codex-panel-rewrite-selection", ephemeral: true }),
    );
    expect(server.request).toHaveBeenCalledWith(
      "turn/start",
      expect.objectContaining({
        model: "gpt-5.4-mini",
        effort: "minimal",
        input: [expect.objectContaining({ type: "text", text: "Rewrite this." })],
        outputSchema: {
          type: "object",
          properties: { replacementText: { type: "string" } },
          required: ["replacementText"],
          additionalProperties: false,
        },
      }),
    );
    server.emit({
      method: "item/reasoning/textDelta",
      params: { threadId: "thread", turnId: "turn", itemId: "reasoning", contentIndex: 0, delta: "thinking" },
    });
    for (const delta of ['{"replacementText":"stream', 'ed"}']) {
      server.emit({ method: "item/agentMessage/delta", params: { threadId: "thread", turnId: "turn", itemId: "answer", delta } });
    }
    server.emit({
      method: "turn/completed",
      params: {
        threadId: "thread",
        turn: appServerCompletedTurnFixture([appServerAgentMessageFixture("answer", '{"replacementText":"final"}')]),
      },
    });

    await expect(result).resolves.toBe("final");
    expect(onProgress.mock.calls.flat()).toEqual([
      { type: "reasoning" },
      { type: "preview", text: '{"replacementText":"stream' },
      { type: "preview", text: '{"replacementText":"streamed"}' },
    ]);
  });

  it("accepts an empty replacement for deleting the selection", async () => {
    const runner: EphemeralStructuredTurnRunner = async () => '{"replacementText":""}';
    await expect(generateSelectionRewrite(runner, runOptions())).resolves.toEqual("");
  });

  it.each(["invalid raw output", '{"replacementText":42}'])(
    "reports invalid structured output with the raw assistant text: %s",
    async (rawText) => {
      const runner = vi.fn<EphemeralStructuredTurnRunner>(async () => rawText);

      await expect(generateSelectionRewrite(runner, runOptions())).rejects.toMatchObject({ rawText });
    },
  );
});

describe("selection rewrite popover", () => {
  it("renders header-like selection content as edits and applies the original replacement", async () => {
    const editor = editorFixture("---");
    selectionRewriteGenerate.mockResolvedValue("++ frontmatter\n");
    openPopover(
      popoverOptions({
        editor: editor.editor,
        input: rewriteInput({
          originalText: "---",
          noteText: "---",
          targetRange: { from: { line: 0, ch: 0 }, to: { line: 0, ch: 3 } },
          selectionOffsets: { from: 0, to: 3 },
        }),
      }),
    );
    await act(async () => {
      expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
      await flushPromises();
    });

    expect(document.querySelector(".codex-panel-diff__line--removed")?.textContent).toBe("---");
    expect(Array.from(document.querySelectorAll(".codex-panel-diff__line--added"), (line) => line.textContent)).toEqual([
      "++ frontmatter",
      "↵",
    ]);
    void act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Apply"]')?.click());
    expect(editor.replaceRange).toHaveBeenCalledWith("++ frontmatter\n", { line: 0, ch: 0 }, { line: 0, ch: 3 }, "codex-panel-rewrite");
  });

  it("generates from the Enter shortcut, renders a preview diff, and applies from the action shortcut", async () => {
    const editor = editorFixture();
    const rewrite = deferred<string>();
    selectionRewriteGenerate.mockImplementation((options: SelectionRewritePortRequest) => {
      options.onProgress({ type: "preview", text: "Partial rewrite" });
      return rewrite.promise;
    });
    openPopover(popoverOptions({ editor: editor.editor }), "");
    const instruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));
    const generate = expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]'));
    expect(generate.disabled).toBe(true);
    await act(async () => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(selectionRewriteGenerate).not.toHaveBeenCalled();
    void act(() => {
      changeInputValue(instruction, "Make it concise.");
    });

    expect(generate.disabled).toBe(false);

    await act(async () => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      await Promise.resolve();
    });

    expect(instruction.disabled).toBe(true);
    expect(generate.disabled).toBe(true);
    expect(document.querySelector(".codex-panel-selection-rewrite__stream-preview")?.textContent).toBe("Partial rewrite");
    void act(() => generate.click());
    expect(selectionRewriteGenerate).toHaveBeenCalledOnce();
    await act(async () => rewrite.resolve("Rewritten sentence."));
    expect(document.querySelector(".codex-panel-selection-rewrite__diff")?.textContent).toContain("Rewritten sentence.");
    const apply = expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Apply"]'));
    expect(apply.disabled).toBe(false);
    expect(document.activeElement).toBe(apply);

    await act(async () => {
      apply.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      await Promise.resolve();
    });

    expect(editor.replaceRange).toHaveBeenCalledWith("Rewritten sentence.", { line: 2, ch: 0 }, { line: 2, ch: 21 }, "codex-panel-rewrite");
    expect(document.querySelector(".codex-panel-selection-rewrite")).toBeNull();
  });

  it("closes from outside pointerdown without closing internal controls", () => {
    openPopover(popoverOptions());
    const generate = expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]'));
    void act(() => {
      generate.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });

    expect(document.querySelector(".codex-panel-selection-rewrite")).not.toBeNull();

    void act(() => {
      document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });

    expect(document.querySelector(".codex-panel-selection-rewrite")).toBeNull();
  });

  it.each(["resolve", "reject"])("aborts on Escape and ignores late progress and %s", async (outcome) => {
    const rewrite = deferred<string>();
    let signal: AbortSignal | undefined;
    selectionRewriteGenerate.mockImplementation((options: SelectionRewritePortRequest) => {
      signal = options.signal;
      return rewrite.promise.finally(() => {
        options.onProgress({ type: "reasoning" });
        options.onProgress({ type: "preview", text: "Late preview" });
      });
    });
    openPopover(popoverOptions());
    await act(async () => {
      expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
      await Promise.resolve();
    });

    void act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    });
    expect(signal?.aborted).toBe(true);
    expect(document.querySelector(".codex-panel-selection-rewrite")).toBeNull();

    if (outcome === "resolve") rewrite.resolve("Late rewrite");
    else rewrite.reject(new Error("Late failure"));
    await act(async () => {
      await flushPromises();
    });

    expect(document.querySelector(".codex-panel-selection-rewrite")).toBeNull();
  });

  it.each([
    { keyName: "IME Enter", event: { key: "Enter", isComposing: true } },
    { keyName: "Shift Enter", event: { key: "Enter", shiftKey: true } },
    { keyName: "Alt Enter", event: { key: "Enter", altKey: true } },
    { keyName: "letter", event: { key: "a" } },
  ])("does not regenerate the preview on $keyName", async ({ event }) => {
    const editor = editorFixture();
    selectionRewriteGenerate.mockResolvedValue("Replacement.");
    const popover = openPopover(popoverOptions({ editor: editor.editor }));
    try {
      await act(async () => {
        expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
        await flushPromises();
      });
      expect(selectionRewriteGenerate).toHaveBeenCalledOnce();
      const control = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));

      await act(async () => {
        control.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...event }));
        await flushPromises();
      });

      expect(selectionRewriteGenerate).toHaveBeenCalledOnce();
      expect(editor.replaceRange).not.toHaveBeenCalled();
      expect(document.querySelector(".codex-panel-selection-rewrite")).not.toBeNull();
    } finally {
      closePopover(popover);
    }
  });

  it("uses mod-enter initially and plain Enter to regenerate a preview with a new instruction", async () => {
    const second = deferred<string>();
    selectionRewriteGenerate.mockResolvedValueOnce("First rewrite.").mockReturnValueOnce(second.promise);
    const popover = openPopover(popoverOptions({ sendShortcut: () => "mod-enter" }));
    const instruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));
    await act(async () => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(selectionRewriteGenerate).not.toHaveBeenCalled();
    await act(async () => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", ctrlKey: true }));
      await flushPromises();
    });
    expect(selectionRewriteGenerate).toHaveBeenCalledOnce();
    void act(() => {
      changeInputValue(instruction, "Try another version.");
    });
    await act(async () => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      await flushPromises();
    });

    void act(() => {
      selectionRewriteGenerate.mock.calls[0]?.[0].onProgress({ type: "preview", text: "Stale progress" });
    });
    expect(document.querySelector(".codex-panel-selection-rewrite__stream-preview")?.textContent).toBe("");
    await act(async () => {
      second.resolve("Second rewrite.");
      await flushPromises();
    });
    expect(selectionRewriteGenerate).toHaveBeenCalledTimes(2);
    expect(selectionRewriteGenerate.mock.calls[1]?.[0].prompt).toContain("Try another version.");
    expect(document.querySelector(".codex-panel-selection-rewrite__diff")?.textContent).toContain("Second rewrite.");
    closePopover(popover);
  });

  it("retries after a failed generation and applies only the successful replacement", async () => {
    const editor = editorFixture();
    selectionRewriteGenerate
      .mockImplementationOnce(async (request) => {
        request.onProgress({ type: "preview", text: "Unfinished replacement" });
        throw new SelectionRewriteOutputError("Invalid rewrite response.", "raw invalid output");
      })
      .mockResolvedValueOnce("Recovered rewrite.");
    openPopover(popoverOptions({ editor: editor.editor }));
    await act(async () => {
      expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
      await flushPromises();
    });

    expect(document.body.textContent).toContain("Invalid rewrite response.");
    expect(document.body.textContent).toContain("raw invalid output");
    expect(document.querySelector(".codex-panel-selection-rewrite__stream-preview")?.textContent).toBe("");
    const apply = expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Apply"]'));
    expect(apply.disabled).toBe(true);
    apply.click();
    expect(editor.replaceRange).not.toHaveBeenCalled();

    await act(async () => {
      expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
      await flushPromises();
    });

    expect(selectionRewriteGenerate).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".codex-panel-selection-rewrite__diff")?.textContent).toContain("Recovered rewrite.");

    await act(async () => {
      expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Apply"]')).click();
      await Promise.resolve();
    });

    expect(editor.replaceRange).toHaveBeenCalledWith("Recovered rewrite.", { line: 2, ch: 0 }, { line: 2, ch: 21 }, "codex-panel-rewrite");
  });

  it("restores the current draft after accidental instruction history navigation", async () => {
    const { popover, instruction } = await instructionHistoryPopover();

    void act(() => {
      changeInputValue(instruction, "First line\nSecond line");
      instruction.setSelectionRange(instruction.value.length, instruction.value.length);
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
    });
    expect(instruction.value).toBe("First line\nSecond line");
    instruction.setSelectionRange(0, 0);
    void act(() => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
    });

    expect(instruction.value).toBe("History item two.");

    void act(() => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }));
    });

    expect(instruction.value).toBe("First line\nSecond line");

    closePopover(popover);
  });

  it("preserves edited instruction history drafts while navigating history", async () => {
    const { popover, instruction } = await instructionHistoryPopover();

    void act(() => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
      changeInputValue(instruction, "Edited history draft.");
      instruction.setSelectionRange(0, 0);
    });

    expect(instruction.value).toBe("Edited history draft.");

    void act(() => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ctrlKey: true, key: "p" }));
    });

    expect(instruction.value).toBe("History item one.");

    void act(() => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }));
    });

    expect(instruction.value).toBe("History item two.");

    void act(() => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ctrlKey: true, key: "n" }));
    });

    expect(instruction.value).toBe("Edited history draft.");

    closePopover(popover);
  });

  it("records edited history items as new entries only when generated", async () => {
    selectionRewriteGenerate.mockResolvedValue("Rewritten.");

    await generateInstructionHistoryItem("Rewrite as bullets.");

    const editingPopover = openPopover(popoverOptions(), "");
    const editingInstruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));

    void act(() => {
      editingInstruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
      changeInputValue(editingInstruction, "Rewrite as numbered bullets.");
    });

    await act(async () => {
      expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
      await flushPromises();
    });

    closePopover(editingPopover);

    const historyPopover = openPopover(popoverOptions(), "");
    const historyInstruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));

    void act(() => {
      historyInstruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
    });

    expect(historyInstruction.value).toBe("Rewrite as numbered bullets.");

    void act(() => {
      historyInstruction.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
    });

    expect(historyInstruction.value).toBe("Rewrite as bullets.");

    closePopover(historyPopover);
  });
});

function rewriteInput(overrides: Partial<SelectionRewriteInput> = {}): SelectionRewriteInput {
  return {
    filePath: "Note.md",
    targetRange: { from: { line: 2, ch: 0 }, to: { line: 2, ch: 21 } },
    selectionOffsets: { from: 11, to: 32 },
    originalText: "Revise this sentence.",
    noteText: "# Heading\n\nRevise this sentence.\n\nNext paragraph.",
    ...overrides,
  };
}

function openPopover(options: SelectionRewritePopoverOptions, instructionText = "Make it clearer."): SelectionRewritePopoverHandle {
  let popover: SelectionRewritePopoverHandle | undefined;
  void act(() => {
    popover = openSelectionRewritePopover(options);
    const instruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));
    changeInputValue(instruction, instructionText);
  });
  return expectPresent(popover);
}

function closePopover(popover: SelectionRewritePopoverHandle): void {
  void act(() => popover.close());
}

async function generateInstructionHistoryItem(instructionText: string): Promise<void> {
  const popover = openPopover(popoverOptions(), instructionText);

  await act(async () => {
    expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')).click();
    await flushPromises();
  });

  closePopover(popover);
}

function popoverOptions(overrides: Partial<SelectionRewritePopoverOptions> = {}): SelectionRewritePopoverOptions {
  return {
    editor: editorFixture().editor,
    // Popover-only cases replace the external editor target; command tests exercise real CodeMirror tracking.
    target: {
      anchorRect: () => new DOMRect(100, 100, 20, 20),
      resolve: () => (overrides.input ?? rewriteInput()).targetRange,
      release: vi.fn(),
    },
    runtimeSettings: () => ({ rewriteSelectionModel: null, rewriteSelectionEffort: null }),
    sendShortcut: () => "enter",
    input: rewriteInput(),
    generateRewrite: selectionRewriteGenerate,
    viewDocument: document,
    viewWindow: window,
    ...overrides,
  };
}

function editorFixture(currentText = "Revise this sentence.") {
  const replaceRange = vi.fn();
  return {
    editor: {
      getRange: () => currentText,
      replaceRange,
    } as unknown as SelectionRewritePopoverOptions["editor"],
    replaceRange,
  };
}

function expectPresent<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected value to be present");
  return value;
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function runOptions(): SelectionRewritePortRequest {
  return {
    prompt: "Rewrite this.",
    runtimeSettings: { rewriteSelectionModel: null, rewriteSelectionEffort: null },
    onProgress: () => undefined,
    signal: new AbortController().signal,
  };
}

async function instructionHistoryPopover() {
  selectionRewriteGenerate.mockResolvedValue("Rewritten.");

  await generateInstructionHistoryItem("History item one.");
  await generateInstructionHistoryItem("History item two.");

  const popover = openPopover(popoverOptions(), "Current draft.");
  const instruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));
  instruction.setSelectionRange(0, 0);
  return { popover, instruction };
}
