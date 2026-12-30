// @vitest-environment jsdom

import * as fc from "fast-check";
import { fromMarkdown } from "mdast-util-from-markdown";
import { act } from "preact/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EphemeralStructuredTurnRunner } from "../../../src/app-server/services/ephemeral-structured-turn";
import { generateSelectionRewrite } from "../../../src/features/selection-rewrite/app-server-adapter";
import { selectionDiffDisplayLines, selectionRewriteProposal } from "../../../src/features/selection-rewrite/diff";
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
import { expectPresent } from "../../support/expect-present";

const selectionRewriteGenerate = vi.fn<GenerateSelectionRewrite>();

installObsidianDomShims();

beforeEach(() => {
  document.body.replaceChildren();
  selectionRewriteGenerate.mockReset();
});

describe("selection rewrite prompt", () => {
  it("uses fences that cannot be closed by note code blocks", () => {
    const selected = "```ts\nconst value = 1;\n```";
    const note = ["````markdown", selected, "````"].join("\n");
    const prompt = buildSelectionRewritePrompt(
      rewriteInput({
        originalText: selected,
        noteText: note,
        targetRange: { from: { line: 1, ch: 0 }, to: { line: 3, ch: 3 } },
        selectionOffsets: { from: 13, to: 39 },
      }),
      "Make it clearer.",
    );

    const blocks = fromMarkdown(prompt).children.filter((node) => node.type === "code");
    expect(blocks.map((block) => block.value)).toEqual(["````markdown\n", selected, "\n````"]);
  });

  it("retains the full rewrite target and bounds its surrounding note context", () => {
    const contextLimit = 20_000;
    const withinLimit = fc.integer({ min: 0, max: contextLimit });
    const overLimit = fc.integer({ min: contextLimit + 1, max: contextLimit * 2 });
    const lengths = fc.oneof(fc.tuple(withinLimit, overLimit), fc.tuple(overLimit, withinLimit));
    fc.assert(
      fc.property(lengths, fc.integer({ min: 1, max: contextLimit + 1 }), ([before, after], size) => {
        const prefix = before ? "b".padStart(before, "a") : "";
        const suffix = after ? "y".padEnd(after, "z") : "";
        const selectedText = "選".repeat(size);
        const prompt = buildSelectionRewritePrompt(
          rewriteInput({
            noteText: prefix + selectedText + suffix,
            originalText: selectedText,
            targetRange: { from: { line: 0, ch: before }, to: { line: 0, ch: before + selectedText.length } },
            selectionOffsets: { from: before, to: before + selectedText.length },
          }),
          "Make it clearer.",
        );
        const blocks = fromMarkdown(prompt).children.flatMap((node) => (node.type === "code" ? [node.value] : []));
        const left = before ? (blocks.shift() ?? "") : "";
        const right = after ? (blocks.pop() ?? "") : "";
        expect(blocks).toEqual([selectedText]);
        expect(prefix.endsWith(left)).toBe(true);
        expect(suffix.startsWith(right)).toBe(true);
        expect(left.length + right.length).toBe(Math.min(before + after, contextLimit));
        expect(left.length).toBeGreaterThanOrEqual(Math.min(before, contextLimit / 2));
        expect(right.length).toBeGreaterThanOrEqual(Math.min(after, contextLimit / 2));
        expect(prompt.split(selectedText)).toHaveLength(2);
        expect(prompt.includes("earlier text omitted")).toBe(left.length < before);
        expect(prompt.includes("later text omitted")).toBe(right.length < after);
      }),
      {
        examples: [
          [[3, 3], 4],
          [[0, 0], contextLimit + 1],
          [[50, 50], 19_900],
          [[10_000, 10_000], 1],
          [[12_000, 12_000], 100],
          [[100, 100], contextLimit + 1],
          [[0, contextLimit + 1], 1],
          [[contextLimit + 1, 0], 1],
        ],
      },
    );
  });

  it.each(["😀", "\r\n"])("keeps adjacent text without splitting %j at the outer edges", (pair) => {
    const near = "近".repeat(9_999);
    const before = "far" + pair + near;
    const prompt = buildSelectionRewritePrompt(
      rewriteInput({
        noteText: before + "選択" + near + pair + "far",
        originalText: "選択",
        selectionOffsets: { from: before.length, to: before.length + 2 },
      }),
      "Shorten.",
    );
    expect(fromMarkdown(prompt).children.flatMap((node) => (node.type === "code" ? [node.value] : []))).toEqual([near, "選択", near]);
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
        const { lines, finalNewline } = selectionRewriteProposal(original, replacement);
        const hadBreak = original.endsWith("\n");
        const hasBreak = replacement.endsWith("\n");
        expect(finalNewline).toBe(hadBreak === hasBreak ? null : hasBreak ? "added" : "removed");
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
    expect(selectionRewriteProposal("a\n\n", "a\n").lines).toEqual([
      { text: " a", kind: "context" },
      { text: "-", kind: "removed" },
    ]);
  });

  it.each([
    { original: "", replacement: "\n", row: { text: "Final newline added", kind: "hunk" } },
    { original: "\r\n", replacement: "", row: { text: "Final newline removed", kind: "hunk" } },
    { original: "", replacement: "text", row: { text: "+text", kind: "added" } },
  ])("shows only the changed row when replacing $original with $replacement", ({ original, replacement, row }) => {
    expect(selectionDiffDisplayLines(selectionRewriteProposal(original, replacement))).toEqual([row]);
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
        expect(selectionDiffDisplayLines(selectionRewriteProposal(original, replacement))).toEqual([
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

    const diff = selectionRewriteProposal(originalText, replacementText)
      .lines.map((line) => line.text)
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
    await pressKey(instruction, "Enter");
    expect(selectionRewriteGenerate).not.toHaveBeenCalled();
    void act(() => {
      changeInputValue(instruction, "Make it concise.");
    });

    expect(generate.disabled).toBe(false);

    await pressKey(instruction, "Enter");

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

    await pressKey(apply, "Enter");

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
    await clickButton("Generate");

    await pressKey(document, "Escape");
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
      await clickButton("Generate");
      expect(selectionRewriteGenerate).toHaveBeenCalledOnce();
      const control = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));

      await pressKey(control, event.key, event);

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
    await pressKey(instruction, "Enter");
    expect(selectionRewriteGenerate).not.toHaveBeenCalled();
    await pressKey(instruction, "Enter", { ctrlKey: true });
    expect(selectionRewriteGenerate).toHaveBeenCalledOnce();
    void act(() => {
      changeInputValue(instruction, "Try another version.");
    });
    await pressKey(instruction, "Enter");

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
    await clickButton("Generate");

    expect(document.body.textContent).toContain("Invalid rewrite response.");
    expect(document.body.textContent).toContain("raw invalid output");
    expect(document.querySelector(".codex-panel-selection-rewrite__stream-preview")?.textContent).toBe("");
    const apply = expectPresent(document.querySelector<HTMLButtonElement>('button[aria-label="Apply"]'));
    expect(apply.disabled).toBe(true);
    apply.click();
    expect(editor.replaceRange).not.toHaveBeenCalled();

    await clickButton("Generate");

    expect(selectionRewriteGenerate).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".codex-panel-selection-rewrite__diff")?.textContent).toContain("Recovered rewrite.");

    await clickButton("Apply");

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
    await pressKey(instruction, "ArrowUp");

    expect(instruction.value).toBe("History item two.");

    await pressKey(instruction, "ArrowDown");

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

    await pressKey(instruction, "p", { ctrlKey: true });

    expect(instruction.value).toBe("History item one.");

    await pressKey(instruction, "ArrowDown");

    expect(instruction.value).toBe("History item two.");

    await pressKey(instruction, "n", { ctrlKey: true });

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

    await clickButton("Generate");

    closePopover(editingPopover);

    const historyPopover = openPopover(popoverOptions(), "");
    const historyInstruction = expectPresent(document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction"));

    await pressKey(historyInstruction, "ArrowUp");

    expect(historyInstruction.value).toBe("Rewrite as numbered bullets.");

    await pressKey(historyInstruction, "ArrowUp");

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

  await clickButton("Generate");

  closePopover(popover);
}

function popoverOptions(overrides: Partial<SelectionRewritePopoverOptions> = {}): SelectionRewritePopoverOptions {
  return {
    editor: editorFixture().editor,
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

async function pressKey(target: EventTarget, key: string, options: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, ...options }));
  });
}

async function clickButton(label: string): Promise<void> {
  await act(async () => {
    expectPresent(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)).click();
  });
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
