// @vitest-environment jsdom

import { h } from "preact";
import { act } from "preact/test-utils";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { SkillMetadata } from "../../../../../src/domain/runtime/catalog";
import type {
  ComposerAttachment,
  ComposerAttachmentHandler,
  ComposerAttachmentSaveResult,
} from "../../../../../src/features/chat/application/composer/attachments";
import type { SelectionContextReference } from "../../../../../src/features/chat/application/composer/context-references";
import { prepareComposerInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { ChatComposerController } from "../../../../../src/features/chat/host/composer/controller";
import { selectChatPanelComposer } from "../../../../../src/features/chat/host/composer/view-projection";
import { createVaultComposerAttachmentHandler } from "../../../../../src/features/chat/host/obsidian/composer-attachments.obsidian";
import { displaySelection, observeSelection } from "../../../../../src/features/chat/host/shell/state-selector";
import { ComposerShell } from "../../../../../src/features/chat/ui/composer/composer";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";
import { deferred } from "../../../../support/async";
import { changeInputValue, installObsidianDomShims } from "../../../../support/dom";
import { expectPresent } from "../../../../support/expect-present";
import { applyPersistentForkFixture } from "../../support/activation-event";
import {
  attachmentFixture,
  attachmentSaveResult,
  composerInputOptions,
  contextProvider,
  noteProvider,
  readingReference,
  resumeComposerThread,
  sharedResourcesFixture,
} from "../../support/composer-input-fixture";
import { chatComposerSharedValuesFixture } from "../../support/shared-display-values";
import { sessionFixture } from "../../support/state";
import { pendingWebSubmissionFixture } from "../../support/web-submission";

installObsidianDomShims();

const emptySharedResources = chatComposerSharedValuesFixture();

type ComposerControllerOptions = ConstructorParameters<typeof ChatComposerController>[0];

function composerControllerFixture({
  sessionActor = createChatSessionActor(),
  subscribe = true,
  ...overrides
}: Partial<ComposerControllerOptions> & { subscribe?: boolean } = {}) {
  const parent = document.createElement("div");
  const options: ComposerControllerOptions = {
    ...composerInputOptions(sessionActor),
    viewId: "view",
    sendShortcut: () => "enter",
    scrollThreadFromComposerEdges: () => false,
    threadScrollFromComposer: vi.fn(),
    runtimeActions: { requestModel: vi.fn(), requestReasoningEffort: vi.fn() },
    togglePlan: vi.fn(),
    toggleAutoReview: vi.fn(),
    toggleFast: vi.fn(),
    canFocus: () => true,
    ...overrides,
  };
  const controller = new ChatComposerController(options);
  const submit = vi.fn();
  const renderShell = vi.fn(() => {
    const model = selectChatPanelComposer(sessionActor.getSnapshot(), emptySharedResources);
    renderUiRoot(parent, h(ComposerShell, controller.renderState(model, { submit })));
  });
  const subscription = subscribe ? sessionActor.subscribe(renderShell) : undefined;
  const lifetime = new DisposableStack();
  lifetime.defer(() => controller.dispose());
  onTestFinished(() => {
    parent.remove();
    subscription?.unsubscribe();
    unmountUiRoot(parent);
    lifetime.dispose();
  });
  return {
    controller,
    parent,
    renderShell,
    sessionActor,
    submit,
    dispose: () => lifetime.dispose(),
    prepareInput: (text: string, snapshot = controller.input.captureInputSnapshot()) =>
      prepareComposerInput(text, snapshot, (target) => options.noteCandidateProvider.resolveFileReference(target)),
  };
}

function mountComposer(options?: Parameters<typeof composerControllerFixture>[0], draft?: string) {
  const fixture = composerControllerFixture(options);
  if (draft !== undefined) fixture.controller.input.setDraft(draft);
  fixture.renderShell();
  return fixture;
}

function expectButtonAndKeyboardSubmit(parent: HTMLElement, submit: ReturnType<typeof vi.fn>, label: string) {
  const send = parent.querySelector<HTMLButtonElement>(".codex-panel__send");
  expect(send?.getAttribute("aria-label")).toBe(label);
  expect(send?.disabled).toBe(false);
  send?.click();
  expect(submit).toHaveBeenCalledOnce();
  submit.mockClear();
  parent.querySelector("textarea")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(submit).toHaveBeenCalledOnce();
}

describe("ChatComposerController", () => {
  it("rejects stale input callbacks during fork return and accepts input again afterwards", () => {
    const saveFiles = vi.fn(async () => attachmentSaveResult([]));
    const { controller, sessionActor, renderShell, submit } = composerControllerFixture({ attachmentHandler: { saveFiles } });
    applyPersistentForkFixture(sessionActor);
    controller.input.setDraft("/mo");
    renderShell();
    const { callbacks } = controller.renderState(selectChatPanelComposer(sessionActor.getSnapshot(), emptySharedResources), { submit });
    const revision = sessionActor.getSnapshot().context.panelTargetRevision;
    sessionActor.send({ type: "panel.cancellation-started", revision });
    const before = sessionActor.getSnapshot().context.composer;
    callbacks.onInput("changed");
    callbacks.onUpdateSuggestions();
    callbacks.onSuggestionInsert({ display: "model", detail: "", replacement: "/model", start: 0 });
    callbacks.onKeydown(new KeyboardEvent("keydown", { key: "Enter" }));
    const transfer = { files: [new File(["image"], "image.png", { type: "image/png" })], items: [] } as unknown as DataTransfer;
    callbacks.onPaste({ clipboardData: transfer, preventDefault: vi.fn() } as unknown as ClipboardEvent);
    callbacks.onDrop({ dataTransfer: transfer, preventDefault: vi.fn() } as unknown as DragEvent);
    expect(sessionActor.getSnapshot().context.composer).toEqual(before);
    expect(saveFiles).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    sessionActor.send({ type: "panel.cancellation-finished", revision });
    callbacks.onInput("changed");
    expect(sessionActor.getSnapshot().context.composer.draft).toBe("changed");
  });

  it.each([
    { canAcceptDirectInput: true, draft: "", action: "Interrupt", placeholder: "Steer the current turn..." },
    { canAcceptDirectInput: true, draft: "unsent draft", action: "Steer", placeholder: "Steer the current turn..." },
    { canAcceptDirectInput: false, draft: "unsent draft", action: "Interrupt", placeholder: "This thread cannot accept messages." },
  ])(
    "keeps button and keyboard $action available with direct input=$canAcceptDirectInput and draft=$draft",
    ({ canAcceptDirectInput, draft, action, placeholder }) => {
      const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread", canAcceptDirectInput } }));
      sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
      const { parent, submit } = mountComposer({ sessionActor }, draft);
      expect(composer(parent).readOnly).toBe(!canAcceptDirectInput);
      expect(composer(parent).getAttribute("placeholder")).toBe(placeholder);
      expectButtonAndKeyboardSubmit(parent, submit, action);
    },
  );

  it.each([
    { name: "plain Enter", shortcut: "enter", key: "Enter", sends: true },
    { name: "Shift+Enter", shortcut: "enter", key: "Enter", shiftKey: true, sends: false },
    { name: "Meta+Enter in Enter mode", shortcut: "enter", key: "Enter", metaKey: true, sends: false },
    { name: "composing Enter", shortcut: "enter", key: "Enter", isComposing: true, sends: false },
    { name: "another key", shortcut: "enter", key: "a", sends: false },
    { name: "Alt+Enter", shortcut: "enter", key: "Enter", altKey: true, sends: false },
    { name: "Meta+Enter", shortcut: "mod-enter", key: "Enter", metaKey: true, sends: true },
    { name: "Ctrl+Enter", shortcut: "mod-enter", key: "Enter", ctrlKey: true, sends: true },
    { name: "plain Enter in modifier mode", shortcut: "mod-enter", key: "Enter", sends: false },
    { name: "Shift+Meta+Enter", shortcut: "mod-enter", key: "Enter", shiftKey: true, metaKey: true, sends: false },
  ] as const)("submits from the textarea for $name only when configured", ({ name: _name, shortcut, sends, ...event }) => {
    const { parent, submit } = mountComposer({ sendShortcut: () => shortcut }, "Message");

    const keydown = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...event });
    parent.querySelector("textarea")?.dispatchEvent(keydown);

    expect(submit).toHaveBeenCalledTimes(sends ? 1 : 0);
    expect(keydown.defaultPrevented).toBe(sends);
  });

  it("focuses only while its panel is foreground unless workspace publication forces it", () => {
    let foreground = false;
    const { controller, parent, renderShell } = composerControllerFixture({ canFocus: () => foreground });
    document.body.append(parent);
    renderShell();
    const composer = parent.querySelector("textarea");
    if (!(composer instanceof HTMLTextAreaElement)) throw new Error("Expected composer textarea.");

    controller.focusComposer();
    expect(document.activeElement).not.toBe(composer);
    controller.input.setDraft("restored", { focus: true });
    expect(document.activeElement).not.toBe(composer);

    controller.focusComposer({ force: true });
    expect(document.activeElement).toBe(composer);
    composer.blur();
    foreground = true;
    controller.focusComposer();
    expect(document.activeElement).toBe(composer);
  });

  it("locks composer input while keeping button and keyboard cancellation of a web import available", () => {
    const { sessionActor, parent, renderShell, submit } = composerControllerFixture();
    sessionActor.send({ type: "web-submission.pending", submission: pendingWebSubmissionFixture(null) });

    renderShell();
    expect(composer(parent).readOnly).toBe(true);
    expectButtonAndKeyboardSubmit(parent, submit, "Cancel web import");
  });

  it("locks composer input without offering cancel after a web submission commits", () => {
    const { sessionActor, parent, renderShell, submit } = composerControllerFixture();
    sessionActor.send({ type: "web-submission.pending", submission: pendingWebSubmissionFixture(null) });
    sessionActor.send({ type: "web-submission.committed", submissionId: "local-web" });

    renderShell();
    const sendButton = parent.querySelector<HTMLButtonElement>(".codex-panel__send");
    expect(composer(parent).readOnly).toBe(true);
    expect(sendButton?.getAttribute("aria-label")).toBe("Send");
    expect(sendButton?.disabled).toBe(true);
    sendButton?.click();
    composer(parent).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps a disconnected subagent composer read-only without slash suggestions", () => {
    const child = { id: "child-thread", provenance: { kind: "subagent", parentThreadId: "parent-thread" } } as const;
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: child }));
    sessionActor.send({ type: "connection.scoped-cleared" });
    const { parent } = mountComposer({ sessionActor });
    typeText(composer(parent), "/");

    expect(composer(parent).readOnly).toBe(true);
    expect(sessionActor.getSnapshot().context.composer.suggestions).toEqual([]);
  });

  it("skips the vault tag lookup while typing plain text", () => {
    const tags = vi.fn(() => ["project/codex"]);
    const { parent, sessionActor } = mountComposer({ noteCandidateProvider: noteProvider({ tags }) });
    changeInputValue(composer(parent), "plain text");
    expect(tags).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.composer.suggestions).toEqual([]);
  });

  it.each([
    { key: "Tab", cursor: "[[Beta Note".length },
    { key: "Enter", cursor: "[[Beta Note]]".length },
  ])("focuses the composer and restores the $key wikilink cursor after rendering", async ({ key, cursor }) => {
    const sessionActor = createChatSessionActor();
    const notes = [
      {
        basename: "Beta Note",
        displayName: "Beta Note",
        path: "topics/Beta Note.md",
        mtime: 30,
        linktext: "Beta Note",
        headings: [{ heading: "Overview", linkHeading: "Overview", level: 1 }],
        recentIndex: null,
      },
    ];
    const { parent, controller } = composerControllerFixture({
      sessionActor,
      subscribe: false,
      noteCandidateProvider: noteProvider({ candidates: () => notes }),
    });
    const session = observeSelection(sessionActor.select((state) => state));
    const selection = displaySelection(() => selectChatPanelComposer(session.value, emptySharedResources));
    const actions = { submit: vi.fn() };
    const ObservedComposer = () => h(ComposerShell, controller.renderState(selection.value, actions));
    document.body.append(parent);

    await act(() => renderUiRoot(parent, h(ObservedComposer, {})));
    await act(() => typeText(composer(parent), "[[bet"));
    await act(() => {
      composer(parent).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", isComposing: true }));
    });
    expect(composer(parent).value).toBe("[[bet");
    expect(composer(parent).selectionStart).toBe(5);
    expect(parent.querySelector(".codex-panel__composer-suggestion")?.textContent).toContain("Beta Note");
    expect(actions.submit).not.toHaveBeenCalled();
    await act(() => {
      composer(parent).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
      expect(document.activeElement).toBe(composer(parent));
    });
    await act(() => {
      composer(parent).dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key }));
    });

    expect(composer(parent).value).toBe("[[Beta Note]]");
    expect(composer(parent).selectionStart).toBe(cursor);
    expect(composer(parent).selectionEnd).toBe(cursor);
  });

  it("accepts protected file dragovers before dropped files are readable", () => {
    const { parent, renderShell } = composerControllerFixture({ subscribe: false });
    const dataTransfer = {
      files: [],
      items: [{ kind: "file", getAsFile: vi.fn(() => null) }],
      types: ["Files"],
      dropEffect: "none",
    };
    const event = transferEvent("dragover", dataTransfer);

    renderShell();
    composer(parent).dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe("copy");
  });

  it.each([
    { outcome: "saved", draft: "", expected: "![[Codex Attachments/diagram.png]]" },
    { outcome: "failed", draft: "Keep this draft", expected: "Keep this draft" },
  ])("keeps input editable and requires a new Send after an attachment is $outcome", async ({ outcome, draft, expected }) => {
    const saved = deferred<ComposerAttachmentSaveResult>();
    const saveFiles = vi.fn(() => saved.promise);
    const onAttachmentError = vi.fn();
    const { parent, sessionActor, submit } = mountComposer({ attachmentHandler: { saveFiles }, onAttachmentError }, draft);
    pasteDiagram(parent);
    expect(parent.querySelector<HTMLButtonElement>(".codex-panel__send")?.disabled).toBe(true);
    expect(composer(parent).readOnly).toBe(false);
    expect(composer(parent).value).toContain("Saving attachment…");
    keydown(composer(parent), "Enter");
    expect(saveFiles).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();

    settleAttachment(saved, outcome);
    await waitForAttachmentSave(sessionActor);
    expect(composer(parent).value).toBe(expected);
    expect(onAttachmentError.mock.calls).toEqual(outcome === "failed" ? [["Attachment save failed."]] : []);
    expect(parent.querySelector<HTMLButtonElement>(".codex-panel__send")?.disabled).toBe(false);
    expect(submit).not.toHaveBeenCalled();

    keydown(composer(parent), "Enter");
    expect(submit).toHaveBeenCalledOnce();
  });

  it("keeps successfully saved files in the draft when another dropped file cannot be written", async () => {
    const paths = new Set<string>(["Files"]);
    const vault = {
      getAbstractFileByPath: (path: string) => (paths.has(path) ? {} : null),
      createFolder: async (path: string) => {
        paths.add(path);
      },
      createBinary: async (path: string) => {
        if (path === "Files/broken.txt") throw new Error("Write failed");
        paths.add(path);
      },
    };
    const onAttachmentError = vi.fn();
    const { controller, parent, sessionActor } = mountComposer({
      attachmentHandler: createVaultComposerAttachmentHandler({ app: { vault } as never, attachmentFolder: () => "Files" }),
      onAttachmentError,
    });
    controller.input.setDraft("Read these");
    composer(parent).dispatchEvent(
      transferEvent("drop", { files: [new File(["first"], "first.txt"), new File(["broken"], "broken.txt")] }),
    );
    await waitForAttachmentSave(sessionActor);
    expect(composer(parent).value).toBe("Read these\n[[Files/first.txt]]");
    expect(controller.input.captureInputSnapshot().attachments.map((attachment) => attachment.path)).toEqual(["Files/first.txt"]);
    expect(onAttachmentError).toHaveBeenCalledWith("Could not save attachments:\nbroken.txt: Write failed");
    expect(paths.has("Files/first.txt")).toBe(true);
  });

  it.each([
    { outcome: "failed", editLabel: false, expected: "keep selected text" },
    { outcome: "failed", editLabel: true, expected: "keep selected text" },
    { outcome: "saved", editLabel: true, expected: "keep \n![[Codex Attachments/diagram.png]]\n text" },
  ])("preserves the moved caret after an attachment is $outcome (edited label: $editLabel)", async ({ outcome, editLabel, expected }) => {
    const saved = deferred<ComposerAttachmentSaveResult>();
    const attachmentHandler = { saveFiles: () => saved.promise };
    const { controller, parent, sessionActor } = mountComposer({ attachmentHandler }, "keep selected text");
    composer(parent).setSelectionRange(5, 13);
    pasteDiagram(parent);
    if (editLabel) controller.input.setDraft(composer(parent).value.replace("Saving attachment…", "Uploading…"));
    composer(parent).setSelectionRange(0, 0);

    settleAttachment(saved, outcome);
    await waitForAttachmentSave(sessionActor);
    expect(composer(parent).value).toBe(expected);
    expect(composer(parent).selectionStart).toBe(0);
    expect(composer(parent).selectionEnd).toBe(0);
  });

  it("blocks steering while an attachment saves and allows interrupt once its placeholder is removed", () => {
    const saved = deferred<ComposerAttachment[]>();
    const sessionActor = createChatSessionActor();
    resumeComposerThread(sessionActor, "thread");
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
    const attachmentHandler = { saveFiles: vi.fn(() => saved.promise.then(attachmentSaveResult)) };
    const { controller, parent, submit } = mountComposer({ sessionActor, attachmentHandler });
    pasteDiagram(parent);
    const steer = parent.querySelector<HTMLButtonElement>('button[aria-label="Steer"]');
    expect(steer?.disabled).toBe(true);
    steer?.click();
    expect(submit).not.toHaveBeenCalled();
    const textarea = composer(parent);
    textarea.value = "";
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(submit).toHaveBeenCalledOnce();
    submit.mockClear();
    controller.input.setDraft("");

    const sendButton = parent.querySelector<HTMLButtonElement>(".codex-panel__send");
    expect(sendButton?.getAttribute("aria-label")).toBe("Interrupt");
    expect(sendButton?.disabled).toBe(false);
    sendButton?.click();

    expect(submit).toHaveBeenCalledOnce();
  });

  it("does not submit or apply saved attachments after disposal", async () => {
    const saved = deferred<ComposerAttachmentSaveResult>();
    const attachmentHandler: ComposerAttachmentHandler = { saveFiles: vi.fn(() => saved.promise) };
    const { controller, parent, sessionActor, submit, dispose } = mountComposer({ attachmentHandler, subscribe: false });

    pasteDiagram(parent);
    keydown(composer(parent), "Enter");
    dispose();
    saved.resolve(attachmentSaveResult([attachmentFixture("diagram")]));
    await saved.promise;

    expect(submit).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.composer.draft).toBe("");
    expect(controller.input.captureInputSnapshot().attachments).toEqual([]);
  });

  it("saves a pasted attachment supplied only through DataTransfer.items", async () => {
    const file = new File(["image"], "diagram.png", { type: "image/png" });
    const saveFiles = vi.fn().mockResolvedValue(attachmentSaveResult([attachmentFixture("diagram")]));
    const { parent, sessionActor, renderShell } = composerControllerFixture({ attachmentHandler: { saveFiles } });
    const event = transferEvent("paste", {
      files: [],
      items: [
        { kind: "string" },
        { kind: "file", getAsFile: () => null },
        { kind: "file", getAsFile: () => new File([], "empty.txt") },
        { kind: "file", getAsFile: () => file },
      ],
    });

    renderShell();
    composer(parent).dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(saveFiles).toHaveBeenCalledWith([file]);
    await waitForAttachmentSave(sessionActor);
    expect(composer(parent).value).toBe("![[Codex Attachments/diagram.png]]");
  });

  it("saves dropped files, restores focus immediately, and preserves later focus on completion", async () => {
    const sessionActor = createChatSessionActor();
    const paper: ComposerAttachment = {
      kind: "file",
      name: "paper",
      path: "Codex Attachments/paper.pdf",
      marker: "[[Codex Attachments/paper.pdf]]",
    };
    const attachmentHandler: ComposerAttachmentHandler = { saveFiles: vi.fn().mockResolvedValue(attachmentSaveResult([paper])) };
    const { prepareInput, parent, renderShell } = composerControllerFixture({ sessionActor, attachmentHandler });

    const otherControl = document.createElement("button");
    document.body.append(parent, otherControl);
    onTestFinished(() => otherControl.remove());
    renderShell();
    composer(parent).dispatchEvent(transferEvent("drop", { files: [new File(["pdf"], "paper.pdf", { type: "application/pdf" })] }));
    expect(document.activeElement).toBe(composer(parent));
    otherControl.focus();
    await waitForAttachmentSave(sessionActor);

    expect(document.activeElement).toBe(otherControl);
    expect(attachmentHandler.saveFiles).toHaveBeenCalledOnce();
    expect(composer(parent).value).toBe("[[Codex Attachments/paper.pdf]]");
    expect(prepareInput(composer(parent).value).input).toEqual([
      { type: "text", text: "[[Codex Attachments/paper.pdf]]" },
      { type: "fileReference", name: "paper", path: "Codex Attachments/paper.pdf" },
    ]);
  });

  it.each([
    ["Enter", "expired"],
    ["click", "expired"],
    ["Enter", "replaced"],
    ["click", "replaced"],
  ])("rejects a stale Reading suggestion on %s when %s", (activation, change) => {
    let selection: SelectionContextReference | null = readingReference("old", "old excerpt");
    const contextReferenceProvider = contextProvider(() => ({ activeNote: null, selection }));
    const { controller, parent } = mountComposer({ contextReferenceProvider });
    typeText(composer(parent), "@sel");
    const staleOption = selectedSuggestion(parent);
    selection = change === "expired" ? null : readingReference("new", "new excerpt");
    if (activation === "click") staleOption.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    else composer(parent).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    expect(composer(parent).value).toBe("@sel");
    expect(controller.input.captureInputSnapshot().selectionSnapshots).toEqual([]);
  });

  it("navigates suggestions and keeps them dismissed until the input changes", () => {
    const { parent } = mountComposer();
    const textarea = composer(parent);
    const press = (key: string, ctrlKey = false) => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, ctrlKey }));
    };
    const options = () => [...parent.querySelectorAll('[role="option"]')];
    typeText(textarea, "/");
    const choices = options().map((option) => option.textContent);
    expect(choices[0]).toContain("/clear");
    expect(choices.length).toBeGreaterThan(1);
    press("ArrowUp");
    expect(selectedSuggestion(parent).textContent).toBe(choices.at(-1));
    press("n", true);
    expect(selectedSuggestion(parent).textContent).toBe(choices[0]);
    press("ArrowDown");
    expect(selectedSuggestion(parent).textContent).toBe(choices[1]);
    press("p", true);
    expect(selectedSuggestion(parent).textContent).toBe(choices[0]);

    press("Escape");
    textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Escape" }));
    expect(options()).toHaveLength(0);
    typeText(textarea, "/");
    expect(options()).toHaveLength(0);
    typeText(textarea, "/st");
    expect(selectedSuggestion(parent).textContent).toContain("/status");
    press("Escape");
    textarea.setSelectionRange(1, 1);
    textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowLeft" }));
    expect(selectedSuggestion(parent).textContent).toContain("/clear");
  });

  it("keeps suggestions closed after inserting at a cursor before later trigger text", () => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "composer.draft-set", draft: "/pla then $ob" });
    const search = skill("obsidian-search");
    const sharedResources = sharedResourcesFixture({ skills: [search] });
    const { parent } = mountComposer({ sessionActor, sharedResources });
    composer(parent).setSelectionRange(4, 4);
    composer(parent).dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "a" }));

    const planSuggestion = expectPresent(parent.querySelector<HTMLElement>(".codex-panel__composer-suggestion"));
    expect(planSuggestion.textContent).toContain("/plan");

    planSuggestion.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

    expect(composer(parent).value).toBe("/plan then $ob");
    expect(composer(parent).selectionStart).toBe("/plan".length);
    expect(sessionActor.getSnapshot().context.composer.suggestions).toEqual([]);
    expect(parent.querySelector<HTMLElement>(".codex-panel__composer-suggestions")?.hidden).toBe(true);
    expect(composer(parent).hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("routes Home/End only for empty input and keeps page scrolling with a draft", () => {
    const threadScrollFromComposer = vi.fn();
    const { parent } = mountComposer({ threadScrollFromComposer });
    const textarea = composer(parent);
    for (const [draft, start, end] of [
      ["", 0, 0],
      ["first\nsecond", 9, 9],
      ["first\nsecond", 3, 8],
      [" \n\t", 0, 0],
      ["", 0, 0],
    ] as const) {
      changeInputValue(textarea, draft);
      textarea.setSelectionRange(start, end);
      threadScrollFromComposer.mockClear();

      expect(keydown(textarea, "Home").defaultPrevented).toBe(draft === "");
      expect(keydown(textarea, "End").defaultPrevented).toBe(draft === "");
      expect(threadScrollFromComposer.mock.calls).toEqual(
        draft === "" ? [[{ kind: "scroll-to", edge: "start" }], [{ kind: "scroll-to", edge: "end" }]] : [],
      );
    }

    changeInputValue(textarea, "first\nsecond");
    threadScrollFromComposer.mockClear();
    expect(keydown(textarea, "PageUp").defaultPrevented).toBe(true);
    expect(keydown(textarea, "PageDown").defaultPrevented).toBe(true);
    expect(threadScrollFromComposer.mock.calls).toEqual([
      [{ kind: "scroll-by", direction: -1, amount: "page" }],
      [{ kind: "scroll-by", direction: 1, amount: "page" }],
    ]);
  });

  it("clears the Preact-owned textarea ref when the composer unmounts", () => {
    const sessionActor = createChatSessionActor();
    sessionActor.send({ type: "composer.draft-set", draft: "state draft" });
    const { controller, parent } = mountComposer({ sessionActor });
    const mountedComposer = composer(parent);
    mountedComposer.value = "stale dom draft";
    const focus = vi.spyOn(mountedComposer, "focus");

    unmountUiRoot(parent);
    controller.input.setDraft("state draft", { focus: true });

    expect(controller.input.draft).toBe("state draft");
    expect(focus).not.toHaveBeenCalled();
  });
});

function keydown(textarea: HTMLTextAreaElement, key: string) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key });
  textarea.dispatchEvent(event);
  return event;
}

function typeText(textarea: HTMLTextAreaElement, value: string) {
  textarea.value = value;
  textarea.setSelectionRange(value.length, value.length);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function pasteDiagram(parent: HTMLElement) {
  composer(parent).dispatchEvent(transferEvent("paste", { files: [new File(["image"], "diagram.png", { type: "image/png" })] }));
}

function settleAttachment(saved: ReturnType<typeof deferred<ComposerAttachmentSaveResult>>, outcome: string) {
  if (outcome === "saved") saved.resolve(attachmentSaveResult([attachmentFixture("diagram")]));
  else saved.reject(new Error("Attachment save failed."));
}

function waitForAttachmentSave(sessionActor: ReturnType<typeof createChatSessionActor>) {
  return vi.waitFor(() => expect(sessionActor.getSnapshot().context.composer.attachmentSavePending).toBe(false));
}

function composer(parent: HTMLElement): HTMLTextAreaElement {
  return expectPresent(parent.querySelector<HTMLTextAreaElement>(".codex-panel__composer-input"));
}

function selectedSuggestion(parent: HTMLElement): HTMLElement {
  return expectPresent(parent.querySelector<HTMLElement>(".codex-panel__composer-suggestion.is-selected"));
}

function transferEvent<T extends { files: readonly File[] }>(type: "paste" | "drop" | "dragover", value: T) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, type === "paste" ? "clipboardData" : "dataTransfer", { value });
  return event;
}
function skill(name: string): SkillMetadata {
  return {
    name,
    description: `${name} description`,
    path: `/vault/skills/${name}/SKILL.md`,
    scope: "repo",
    pluginId: null,
    enabled: true,
  };
}
