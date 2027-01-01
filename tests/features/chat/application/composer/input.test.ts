import { describe, expect, it, vi } from "vitest";
import type { ComposerContextReferences } from "../../../../../src/features/chat/application/composer/context-references";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { SubmissionInput } from "../../../../../src/features/chat/application/submission/input-claim";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import { expectPresent } from "../../../../support/expect-present";
import { panelThreadFixture } from "../../../../support/panel-thread";
import {
  contextProvider,
  createInput,
  editorReference,
  noteProvider,
  readingReference,
  resumeComposerThread,
  sharedResourcesFixture,
} from "../../support/composer-input-fixture";
import { sessionFixture } from "../../support/state";

describe("ComposerInput", () => {
  it.each(["cancel", "submit"] as const)("admits only the first queued fork operation (%s)", async (first) => {
    const { input, sessionActor } = createInput();
    sessionActor.send({ type: "panel.fork-draft-applied", preparation: sideChatDraft("source", null) });
    const accepted = vi.fn();
    const cancel = () =>
      sessionActor.send({
        type: "panel.cancellation-started",
        revision: sessionActor.getSnapshot().context.panelTargetRevision,
        onAccepted: accepted,
      });
    let submission: ReturnType<typeof input.claimSubmission> | undefined;
    const subscription = sessionActor
      .select((s) => s.context.composer.draft)
      .subscribe((draft) => {
        if (draft !== "ready") return;
        if (first === "cancel") cancel();
        submission = input.claimSubmission();
        cancel();
      });
    input.setDraft("ready");
    const claim = await submission;
    expect(accepted).toHaveBeenCalledTimes(first === "cancel" ? 1 : 0);
    expect(claim?.text).toBe(first === "submit" ? "ready" : undefined);
    expect(input.draft).toBe(first === "submit" ? "" : "ready");
    subscription.unsubscribe();
    claim?.settle("accepted");
  });

  it("ignores a delayed cancellation after the next submission owns the draft", async () => {
    const { input, sessionActor } = createInput();
    input.setDraft("first");
    const first = await input.claimSubmission();
    const previous = sessionActor.getSnapshot().context.inputClaim;
    expect(previous).not.toBeNull();
    first?.settle("accepted");
    input.setDraft("second");
    const second = await input.claimSubmission();
    input.setDraft("next");
    input.cancelSubmission(previous);
    expect(second?.isCurrent()).toBe(true);
    expect(input.draft).toBe("next");
    second?.settle("failed");
    expect(input.draft).toBe("second\n\nnext");
  });

  it("reports one disposition when a late failure follows acceptance", () => {
    const { input, sessionActor } = createInput();
    const dispositions: string[] = [];
    const claim = new SubmissionInput(
      "First",
      input.captureInputSnapshot(),
      () => sessionActor.getSnapshot(),
      (outcome) => dispositions.push(outcome),
    );
    claim.settle("accepted");
    claim.settle("failed");
    expect(dispositions).toEqual(["accepted"]);
  });

  it("grants one claim when two submissions are requested from a session subscriber", async () => {
    const { input, sessionActor } = createInput();
    const pending: ReturnType<typeof input.claimSubmission>[] = [];
    const subscription = sessionActor
      .select((s) => s.context.composer.draft)
      .subscribe((draft) => {
        if (draft === "first") pending.push(input.claimSubmission(), input.claimSubmission());
      });
    input.setDraft("first");
    const [first, second] = await Promise.all(pending);
    expect(first?.text).toBe("first");
    expect(second).toBeNull();
    subscription.unsubscribe();
    input.setDraft("next");
    first?.settle("failed");
    expect(input.draft).toBe("first\n\nnext");
  });

  it.each(["composer", "literal"])("does not revive stale %s input after returning to its original thread", async (source) => {
    const sessionActor = createChatSessionActor();
    resumeComposerThread(sessionActor, "first");
    const { input } = createInput({ sessionActor });
    input.setDraft("/web https://example.com");
    const staleClaim = source === "composer" ? await input.claimSubmission() : await input.claimTextSubmission("Side message");

    resumeComposerThread(sessionActor, "second");
    resumeComposerThread(sessionActor, "first");
    input.setDraft("returned-thread draft");

    expect(sessionActor.getSnapshot().context.inputClaim).toBeNull();
    expect(staleClaim?.isCurrent()).toBe(false);
    staleClaim?.settle("failed");
    expect(sessionActor.getSnapshot().context.composer.draft).toBe("returned-thread draft");
    expect(await input.claimSubmission()).not.toBeNull();
  });

  it("does not carry an adopted submission into an unexpected panel target", async () => {
    const sessionActor = createChatSessionActor();
    resumeComposerThread(sessionActor, "source");
    const { input } = createInput({ sessionActor });
    input.setDraft("/resume intended");
    const claim = await input.claimSubmission();
    input.setDraft("source draft");
    claim?.adoptPanelTarget("intended");

    resumeComposerThread(sessionActor, "other");

    expect(sessionActor.getSnapshot().context.composer.draft).toBe("");
    expect(sessionActor.getSnapshot().context.inputClaim).toBeNull();
    claim?.settle("failed");
    expect(sessionActor.getSnapshot().context.composer.draft).toBe("");
  });

  it("captures completed thread identity across message edits and drops it when the title token changes", () => {
    const sessionActor = createChatSessionActor();
    const completedTitle = "Target thread";
    const threads = [panelThreadFixture({ id: "target-thread", name: completedTitle })];
    const { input, edit, insertFirstSuggestion } = createInput({
      sessionActor,
      sharedResources: sharedResourcesFixture({ threads }),
    });
    edit("/refer target");
    insertFirstSuggestion();

    expect(input.draft).toBe(`/refer "${completedTitle}" `);
    expect(input.captureInputSnapshot().threadCommandTarget).toEqual({
      command: "refer",
      threadId: "target-thread",
      title: completedTitle,
    });

    edit(`${input.draft}summarize`);
    expect(input.captureInputSnapshot().threadCommandTarget?.threadId).toBe("target-thread");

    edit(input.draft.replace(completedTitle, "edited title"));
    expect(input.captureInputSnapshot().threadCommandTarget).toBeUndefined();
  });

  it.each([
    ["/f", "/fork", false],
    ["/f", "/fast", false],
    ["/b", "/btw", false],
    ["/r", "/rollback", false],
    ["/g", "/goal", false],
    ["/c", "/compact", true],
  ])("applies ephemeral-thread suggestion policy for %s -> %s", (draft, suggestion, available) => {
    const sessionActor = createChatSessionActor(
      sessionFixture({
        activeThread: {
          id: "side-thread",
          lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source-thread", sourceThreadTitle: "Source" },
        },
      }),
    );
    const { edit } = createInput({ sessionActor });

    edit(draft);

    expect(
      sessionActor
        .getSnapshot()
        .context.composer.suggestions.map((item) => item.replacement)
        .includes(suggestion),
    ).toBe(available);
  });

  it("sends bare @active and @selection as text even with a selection in the current note", () => {
    const selection = editorReference("selected text", 0);
    const { prepareInput } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote: selection, selection })),
    });
    const text = "Organize this @active and @selection";
    expect(prepareInput(text)).toEqual({ text, input: [{ type: "text", text }] });
  });

  it("completes external @active as a Markdown file URI and drops the captured file when its link is edited", () => {
    const activeNote = { name: "A#B|C", path: "/outside/A#B|C.md", linktext: "file:///outside/A%23B%7CC.md" };
    const { input, edit, insertFirstSuggestion, prepareInput } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote, selection: null })),
    });
    edit("@active");
    insertFirstSuggestion();
    const marker = "[A#B|C](file:///outside/A%23B%7CC.md)";
    expect(input.draft).toBe(marker);
    const { input: sent } = prepareInput(marker);
    expect(sent).toContainEqual({ type: "fileReference", name: activeNote.name, path: activeNote.path });
    expect(sent).toContainEqual(
      expect.objectContaining({ type: "additionalContext", value: expect.stringContaining(`- ${marker} -> ${activeNote.path}`) }),
    );
    edit("[A](file:///outside/changed.md)");
    expect(prepareInput(input.draft).input.some((item) => item.type === "fileReference")).toBe(false);
  });

  it("completes external @selection as a Markdown file URI and restores its snapshot after a failed submission", async () => {
    const selection = {
      name: "A`B.md",
      path: "/outside/A`B.md",
      linktext: "file:///outside/A%60B.md",
      text: "selected text",
      range: { from: { line: 0, ch: 0 }, to: { line: 0, ch: 13 } },
    };
    const { input, edit, insertFirstSuggestion, prepareInput } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote: selection, selection })),
    });
    edit("@selection");
    insertFirstSuggestion();
    const marker = '[A\\`B.md](file:///outside/A%60B.md) "selected text"';
    expect(input.draft).toBe(marker);
    const claim = await input.claimSubmission();
    expect(claim).not.toBeNull();
    claim?.settle("failed");
    expect(input.draft).toBe(marker);
    const sent = prepareInput(input.draft);
    expect(sent.text).toBe('[A\\`B.md](file:///outside/A%60B.md) `"selected text"`');
    expect(sent.input).toContainEqual({ type: "fileReference", name: selection.name, path: selection.path });
    expect(sent.input).toContainEqual(
      expect.objectContaining({ type: "additionalContext", value: expect.stringContaining("selected text") }),
    );
  });

  it.each([
    { source: "vault", path: "Note.md", linktext: "Note", link: "[[Note]]" },
    { source: "external", path: "/outside/Note.md", linktext: "file:///outside/Note.md", link: "[Note](file:///outside/Note.md)" },
  ])("keeps the $source note link when numbered quotations are reordered and sent", ({ path, linktext, link }) => {
    const note = { name: "Note", path, linktext };
    let selection = { ...readingReference("first", 'I" means the speaker'), ...note };
    const { input, edit, insertFirstSuggestion, prepareInput } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote: note, selection })),
    });
    edit("@selection");
    insertFirstSuggestion();
    const first = `${link} "I" means the speaker"`;
    expect(input.draft).toBe(first);
    selection = { ...readingReference("second", "I"), ...note };
    edit(`${first}\n@selection`);
    insertFirstSuggestion();
    const second = `${link} (2) "I"`;
    expect(input.draft).toBe(`${first}\n${second}`);

    edit(`${second}\n${first}`);
    const { text, input: sent } = prepareInput(input.draft);
    expect(text).toBe(`${link} (2) \`"I"\`\n${link} \`"I" means the speaker"\``);
    expect(sent.filter((item) => item.type === "fileReference")).toEqual([{ type: "fileReference", name: "Note", path }]);
    const context = sent.find((item) => item.type === "additionalContext")?.value;
    expect(context).toContain(`${first}:\nI" means the speaker`);
    expect(context?.split("\n\n")).toContain(`${second}:\nI`);
  });

  it("rejects a closed @active candidate, resolves the open note at acceptance, then preserves that reference for sending", () => {
    const sessionActor = createChatSessionActor();
    const alpha = { name: "Alpha", path: "notes/Alpha.md", linktext: "Alpha" };
    let references: ComposerContextReferences = {
      activeNote: alpha,
      selection: null,
    };
    const { prepareInput, input, edit, insertFirstSuggestion } = createInput({
      sessionActor,
      noteCandidateProvider: noteProvider({ resolveFileReference: () => null }),
      contextReferenceProvider: contextProvider(() => references),
    });

    edit("@active");
    references = { activeNote: null, selection: null };
    insertFirstSuggestion();
    expect(input.draft).toBe("@active");
    expect(sessionActor.getSnapshot().context.composer.suggestions).toEqual([]);
    expect(input.captureInputSnapshot().activeNoteSnapshots).toEqual([]);

    references = { activeNote: alpha, selection: null };
    edit("@active");
    expect(sessionActor.getSnapshot().context.composer.suggestions[0]?.replacement).toBe("[[Alpha]]");
    references = {
      activeNote: { name: "Beta", path: "notes/Beta.md", linktext: "Beta" },
      selection: null,
    };
    insertFirstSuggestion();
    const completedActiveNoteReference = input.draft;
    const snapshot = input.captureInputSnapshot();
    references = { activeNote: null, selection: null };

    expect(completedActiveNoteReference).toBe("[[Beta]]");
    expect(prepareInput(completedActiveNoteReference).input).toContainEqual({
      type: "fileReference",
      name: "Beta",
      path: "notes/Beta.md",
    });

    input.setDraft("", { clearSuggestions: true });
    expect(prepareInput(completedActiveNoteReference, snapshot).input).toContainEqual({
      type: "fileReference",
      name: "Beta",
      path: "notes/Beta.md",
    });
  });

  it("keeps Reading excerpts distinct through claims and failed restoration", async () => {
    const prefix = "The train leaves Central Station on Thursday at ";
    let selection = readingReference("capture-a", `${prefix}08:00.`);
    const { input, prepareInput, edit, insertFirstSuggestion } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote: null, selection })),
    });
    edit("@sel");
    insertFirstSuggestion();
    const firstDraft = input.draft;
    expect(firstDraft).toBe(`[[Alpha]] "${prefix}…"`);
    const claim = await input.claimSubmission();
    selection = { ...readingReference("capture-b", `${prefix}12:00.`), linktext: "Alpha.md" };
    edit("@sel");
    insertFirstSuggestion();
    const secondDraft = input.draft;
    expect(secondDraft).toBe(`[[Alpha]] (2) "${prefix}12:00."`);
    claim?.settle("failed");
    expect(input.captureInputSnapshot().selectionSnapshots.map((snapshot) => snapshot.reference.text)).toEqual([
      `${prefix}08:00.`,
      `${prefix}12:00.`,
    ]);

    const context = expectPresent(prepareInput(input.draft).input.find((item) => item.type === "additionalContext"));
    expect(context.kind).toBe("untrusted");
    expect(context.value).toContain("not verified excerpt provenance or an edit location");
    expect(context.value).toContain(`${firstDraft}:\n${prefix}08:00.`);
    expect(context.value).toContain(`${secondDraft}:\n${prefix}12:00.`);
  });

  it.each(["Reading", "editor"])(
    "keeps the citation and omits ambiguous locations when Reading recaptures identical text from a different %s location",
    (mode) => {
      const original = readingReference("original", "The platform is closed.");
      let selection = mode === "editor" ? editorReference(original.text, 2) : { ...original, sourceSection: { firstLine: 3, lastLine: 4 } };
      const { input, edit, insertFirstSuggestion, prepareInput } = createInput({
        contextReferenceProvider: contextProvider(() => ({
          activeNote: null,
          selection,
        })),
      });
      edit("@selection");
      insertFirstSuggestion();
      const citation = '[[Alpha]] "The platform is closed."';
      expect(input.draft).toBe(citation);
      const context = () => prepareInput(input.draft).input.find((item) => item.type === "additionalContext")?.value;
      expect(context()).toContain(mode === "editor" ? "source range 3:1-3:24" : "Source section: Alpha.md, lines 3–4");
      selection = { ...readingReference("later", original.text), sourceSection: { firstLine: 10, lastLine: 10 } };
      edit(`${citation} and @selection`);
      insertFirstSuggestion();
      expect(input.draft).toBe(`${citation} and ${citation}`);
      expect(context()).toContain(`${citation}:\nThe platform is closed.`);
      expect(context()).not.toContain("Source section");
      expect(context()).not.toContain("source range");
    },
  );

  it("keeps later exact source locations separate when the quoted text is identical", async () => {
    const first = editorReference("same text", 0);
    let selection = first;
    const { input, prepareInput, edit, insertFirstSuggestion } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote: null, selection })),
    });
    edit("@sel");
    insertFirstSuggestion();
    const plain = '[[Alpha]] "same text"';
    expect(input.draft).toBe(plain);
    const claim = await input.claimSubmission();
    selection = { ...first, range: { from: { line: 19, ch: 0 }, to: { line: 19, ch: 9 } } };
    edit("@sel");
    insertFirstSuggestion();
    const located = '[[Alpha]] (20:1-20:10) "same text"';
    expect(input.draft).toBe(located);
    claim?.settle("failed");
    expect(input.draft).toBe(`${plain}\n\n${located}`);
    expect(input.captureInputSnapshot().selectionSnapshots).toHaveLength(2);

    edit(located);
    expect(input.captureInputSnapshot().selectionSnapshots).toMatchObject([{ reference: selection, marker: located }]);
    const context = prepareInput(located).input.find((item) => item.type === "additionalContext");
    expect(context).toMatchObject({ value: expect.stringContaining("source range 20:1-20:10") });
    expect(context).toMatchObject({ value: expect.not.stringContaining("source range 1:1-1:10") });

    edit(located.replace("same text", "same tex"));
    expect(input.captureInputSnapshot().selectionSnapshots).toEqual([]);
  });

  it("does not rebind a damaged coordinate citation to the first source location", () => {
    const first = editorReference("same text", 0);
    let selection = first;
    const { input, prepareInput, edit, insertFirstSuggestion } = createInput({
      contextReferenceProvider: contextProvider(() => ({ activeNote: null, selection })),
    });
    edit("@sel");
    insertFirstSuggestion();
    const firstMarker = input.draft;
    selection = editorReference("same text", 19);
    edit(`${firstMarker}\n@sel`);
    insertFirstSuggestion();
    expect(input.captureInputSnapshot().selectionSnapshots).toHaveLength(2);
    const damaged = '[[Alpha]] (20:1-20:10 "same text"';
    edit(`${firstMarker}\n${damaged}`);
    expect(input.captureInputSnapshot().selectionSnapshots).toMatchObject([{ marker: firstMarker, reference: first }]);
    edit(damaged);
    expect(input.captureInputSnapshot().selectionSnapshots).toEqual([]);
    expect(prepareInput(damaged).input).not.toContainEqual(
      expect.objectContaining({ type: "additionalContext", value: expect.stringContaining("source range") }),
    );
  });

  it("reuses a Reading citation while refreshing emphasis from the current original candidate", () => {
    let selection = readingReference("first", "same text");
    const previousEmphasis = { release: vi.fn(), setEnabled: vi.fn() };
    const freshEmphasis = { release: vi.fn(), setEnabled: vi.fn() };
    const retainSelectionEmphasis = vi.fn().mockReturnValueOnce(previousEmphasis).mockReturnValueOnce(freshEmphasis);
    const { input, edit, insertFirstSuggestion } = createInput({
      contextReferenceProvider: {
        ...contextProvider(() => ({ activeNote: null, selection })),
        retainSelectionEmphasis,
      },
    });
    edit("@sel");
    insertFirstSuggestion();
    selection = readingReference("fresh", "same text");
    edit(`${input.draft}\n@sel`);
    insertFirstSuggestion();
    expect(input.draft).toBe('[[Alpha]] "same text"\n[[Alpha]] "same text"');
    expect(input.captureInputSnapshot().selectionSnapshots).toHaveLength(1);
    expect(retainSelectionEmphasis).toHaveBeenLastCalledWith(selection);
    expect(previousEmphasis.release).toHaveBeenCalledOnce();
    expect(freshEmphasis.release).not.toHaveBeenCalled();
  });

  it("keeps a captured selection after its provider and editable draft change", () => {
    let selection = {
      ...editorReference("initial\nselection", 41),
      range: { from: { line: 41, ch: 0 }, to: { line: 42, ch: 9 } },
      path: "notes/Alpha.md",
      linktext: "notes/Alpha",
    };
    const { input, edit, insertFirstSuggestion, prepareInput } = createInput({
      noteCandidateProvider: noteProvider({ resolveFileReference: () => ({ name: "Alpha", path: "notes/Alpha.md" }) }),
      contextReferenceProvider: contextProvider(() => ({ activeNote: null, selection })),
    });
    edit("@sel");
    insertFirstSuggestion();
    const snapshot = input.captureInputSnapshot();
    expect(input.draft).toBe('[[notes/Alpha]] "initial selection"');
    selection = { ...selection, text: "changed selection", path: "notes/Beta.md" };
    input.setDraft("");

    const prepared = prepareInput('[[notes/Alpha]] "initial selection"', snapshot);
    expect(prepared.input).toContainEqual({ type: "fileReference", name: "Alpha", path: "notes/Alpha.md" });
    expect(prepared.input).toContainEqual(
      expect.objectContaining({
        type: "additionalContext",
        kind: "untrusted",
        value: expect.stringContaining('[[notes/Alpha]] "initial selection" -> notes/Alpha.md (source range 42:1-43:10)'),
      }),
    );
    expect(prepared.input).not.toContainEqual(expect.objectContaining({ value: expect.stringContaining("changed selection") }));
    expect(input.captureInputSnapshot().selectionSnapshots).toEqual([]);
    expect(prepareInput('[[notes/Alpha]] "initial selection"').input).toContainEqual(
      expect.objectContaining({
        type: "additionalContext",
        value: "Obsidian references for the current user input:\n- [[notes/Alpha]] -> notes/Alpha.md",
      }),
    );
  });

  it("restores claimed emphasis but keeps the newer owner of a duplicate citation", async () => {
    let selection = editorReference("first excerpt", 0);
    const first = { release: vi.fn(), setEnabled: vi.fn() };
    const claimedDuplicate = { release: vi.fn(), setEnabled: vi.fn() };
    const newerDuplicate = { release: vi.fn(), setEnabled: vi.fn() };
    const retainSelectionEmphasis = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(claimedDuplicate)
      .mockReturnValueOnce(newerDuplicate);
    const { input, edit, insertFirstSuggestion } = createInput({
      contextReferenceProvider: { ...contextProvider(() => ({ activeNote: null, selection })), retainSelectionEmphasis },
    });
    edit("@sel");
    insertFirstSuggestion();
    selection = editorReference("second excerpt", 19);
    edit(`${input.draft}\n@sel`);
    insertFirstSuggestion();
    const claim = await input.claimSubmission();
    expect(first.setEnabled).toHaveBeenLastCalledWith(false);
    expect(claimedDuplicate.setEnabled).toHaveBeenLastCalledWith(false);
    expect(first.release).not.toHaveBeenCalled();
    expect(claimedDuplicate.release).not.toHaveBeenCalled();

    edit("@sel");
    insertFirstSuggestion();
    claim?.settle("failed");
    expect(first.setEnabled).toHaveBeenLastCalledWith(true);
    expect(claimedDuplicate.release).toHaveBeenCalledOnce();
    expect(newerDuplicate.release).not.toHaveBeenCalled();
    expect(input.captureInputSnapshot().selectionSnapshots.map(({ reference }) => reference.text)).toEqual([
      "first excerpt",
      "second excerpt",
    ]);

    edit('[[Alpha]] "second excerpt"');
    expect(first.release).toHaveBeenCalledOnce();
    expect(newerDuplicate.release).not.toHaveBeenCalled();
    edit("");
    expect(newerDuplicate.release).toHaveBeenCalledOnce();
  });

  it("releases claimed selection emphasis when the submission is accepted", async () => {
    const emphasis = { release: vi.fn(), setEnabled: vi.fn() };
    const { input, edit, insertFirstSuggestion } = createInput({
      contextReferenceProvider: {
        ...contextProvider(() => ({ activeNote: null, selection: editorReference("selected", 0) })),
        retainSelectionEmphasis: () => emphasis,
      },
    });
    edit("@sel");
    insertFirstSuggestion();
    const claim = await input.claimSubmission();
    expect(emphasis.setEnabled).toHaveBeenLastCalledWith(false);
    expect(emphasis.release).not.toHaveBeenCalled();
    claim?.settle("accepted");
    expect(emphasis.release).toHaveBeenCalledOnce();
    expect(input.captureInputSnapshot().selectionSnapshots).toEqual([]);
  });
});
