import { type App, Component, MarkdownView, type TFile } from "obsidian";
import { editorSelectionRange } from "../../../../shared/obsidian/editor-selection.obsidian";
import { retainEditorSelectionEmphasis, type SelectionEmphasis } from "../../../../shared/obsidian/editor-selection-emphasis.obsidian";
import { fileReferencePath } from "../../../../shared/obsidian/file-path.obsidian";
import type { ActiveNoteContextReference, SelectionContextReference } from "../../application/composer/context-references";
import type { LocalIdSource } from "../../application/local-id-source";
import { readingSelectionEmphases } from "./reading-selection-emphasis.dom";
import { readingSourceSection } from "./reading-source-section.obsidian";

export interface SelectionTarget {
  view: MarkdownView;
  file: TFile;
  path: string;
  root: HTMLElement;
  document: Document;
  mode: ReturnType<MarkdownView["getMode"]>;
}

interface ReadingSelection {
  text: string;
  id: string;
  range: Range | null;
}

export class SelectionBinding extends Component {
  private readingSelection: ReadingSelection | null = null;
  private candidateEmphasis: SelectionEmphasis | null = null;
  private readonly emphases: ReturnType<typeof readingSelectionEmphases>;
  private observer: MutationObserver | null = null;

  constructor(
    readonly target: SelectionTarget,
    private readonly app: App,
    private readonly selectionIds: LocalIdSource,
    private readonly isPanelForeground: () => boolean,
    private readonly isCurrentTarget: () => boolean,
  ) {
    super();
    this.emphases = readingSelectionEmphases(target.root);
  }

  matches(next: SelectionTarget): boolean {
    const previous = this.target;
    return (
      previous.view === next.view &&
      previous.file === next.file &&
      previous.path === next.path &&
      previous.root === next.root &&
      previous.document === next.document &&
      previous.mode === next.mode
    );
  }

  override onload(): void {
    this.register(() => {
      this.clearSelectionCandidate();
    });
    this.register(() => {
      this.emphases.dispose();
    });
    this.registerSelectionEvents(this.target);
    this.observer = this.observeSelectionTarget(this.target);
  }

  selectionReference(note: ActiveNoteContextReference, detail?: "source-section"): SelectionContextReference | null {
    const { view, root, file, mode } = this.target;
    if (mode === "preview") {
      this.refreshReadingEmphases();
      const reading = this.readingSelection;
      if (!reading) return null;
      const sourceSection = detail === "source-section" && reading.range && readingSourceSection(this.app, root, reading.range, file.path);
      return { ...note, range: null, text: reading.text, selectionId: reading.id, ...(sourceSection && { sourceSection }) };
    }
    const text = view.editor.getSelection();
    return text.trim() ? { ...note, range: editorSelectionRange(view.editor), text } : null;
  }

  retainReadingEmphasis(selection: Extract<SelectionContextReference, { range: null }>) {
    this.refreshReadingEmphases();
    const reading = this.readingSelection;
    if (!reading?.range || reading.id !== selection.selectionId || fileReferencePath(this.target.file) !== selection.path) return null;
    return this.emphases.retain(reading.range);
  }

  syncCandidateVisibility(): void {
    const sourceFocused = this.target.view.containerEl.contains(this.target.document.activeElement);
    this.candidateEmphasis?.setVisible(this.isPanelForeground() && !sourceFocused);
  }

  private registerSelectionEvents(target: SelectionTarget): void {
    const { view, root } = target;
    this.registerDomEvent(target.document, "selectionchange", () => {
      if (!this.readingSelection || this.app.workspace.getActiveViewOfType(MarkdownView) !== view) return;
      const selection = target.document.getSelection();
      if (selection?.anchorNode && root.contains(selection.anchorNode) && selection.focusNode && root.contains(selection.focusNode)) {
        const activeElement = target.document.activeElement;
        this.captureReadingSelection(
          activeElement === target.document.body || (activeElement !== null && view.containerEl.contains(activeElement)),
        );
      }
    });
    this.registerDomEvent(
      target.document,
      "pointerdown",
      (event) => {
        const node = event.target;
        if (!node || !("nodeType" in node)) return;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Browser pointer targets exposing nodeType are Nodes; the structural probe also accepts nodes adopted across view windows.
        if (view.containerEl.contains(node as Node)) this.clearSelectionCandidate();
        else if (this.readingSelection) this.captureReadingSelection(false);
      },
      true,
    );
    this.registerDomEvent(root, "pointerup", () => {
      this.captureReadingSelection(true);
    });
    this.registerDomEvent(
      root,
      "keydown",
      (event) => {
        if (event.key === "Escape") this.clearSelectionCandidate();
        else if (this.readingSelection) this.captureReadingSelection(false);
      },
      true,
    );
    this.registerDomEvent(root, "keyup", (event) => {
      const navigation = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key);
      const selecting = (navigation && event.shiftKey) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a");
      if (selecting || (navigation && this.readingSelection !== null)) {
        if (selecting && this.readingSelection?.range === null) this.clearSelectionCandidate();
        this.captureReadingSelection(true);
      }
    });
    this.registerDomEvent(view.containerEl, "focusin", () => {
      this.releaseCandidateEmphasis();
    });
    this.registerDomEvent(
      view.containerEl,
      "focusout",
      (event) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- A browser focus target exposing nodeType is a Node, including targets adopted across view windows.
        if (event.relatedTarget && "nodeType" in event.relatedTarget && view.containerEl.contains(event.relatedTarget as Node)) return;
        if (this.readingSelection) this.captureReadingSelection(false);
        const range = this.readingSelection?.range;
        if (range && !this.candidateEmphasis) this.candidateEmphasis = this.emphases.retain(range) ?? null;
        this.captureEditorCandidate();
        this.syncCandidateVisibility();
      },
      true,
    );
  }

  private observeSelectionTarget(target: SelectionTarget): MutationObserver | null {
    // Public workspace events do not specify a mode-change notification. Revalidate
    // this view on DOM changes without treating ordinary preview rendering as expiry.
    const viewWindow = target.document.defaultView;
    if (!viewWindow) return null;
    const observer = new viewWindow.MutationObserver((mutations) => {
      this.refreshReadingEmphases(mutations);
      this.isCurrentTarget();
    });
    observer.observe(target.view.containerEl, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    this.register(() => {
      observer.disconnect();
    });
    return observer;
  }

  captureReadingSelection(clearEmpty: boolean): void {
    if (!this.isCurrentTarget()) return;
    const target = this.target;
    if (target.mode !== "preview") return;
    this.refreshReadingEmphases();
    const selected = currentReadingSelection(target.root);
    if (!selected) {
      if (clearEmpty) this.clearSelectionCandidate();
      return;
    }
    const { range, text } = selected;
    const previous = this.readingSelection;
    if (
      previous?.text === text &&
      previous.range &&
      previous.range.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
      previous.range.compareBoundaryPoints(Range.END_TO_END, range) === 0
    )
      return;
    this.clearSelectionCandidate();
    const captured = range.cloneRange();
    this.readingSelection = { text, id: this.selectionIds.next("selection"), range: captured };
    this.candidateEmphasis = this.emphases.retain(captured) ?? null;
    this.syncCandidateVisibility();
  }

  captureEditorCandidate(): void {
    if (!this.isCurrentTarget()) return;
    const target = this.target;
    if (target.mode === "preview") return;
    this.releaseCandidateEmphasis();
    const editor = target.view.editor;
    if (!editor.getSelection().trim()) return;
    this.candidateEmphasis = retainEditorSelectionEmphasis(editor, editorSelectionRange(editor), {
      untilSelectionChanges: true,
    });
    this.syncCandidateVisibility();
  }

  releaseCandidateEmphasis(): void {
    this.candidateEmphasis?.release();
    this.candidateEmphasis = null;
  }

  private clearSelectionCandidate(): void {
    this.releaseCandidateEmphasis();
    this.readingSelection = null;
  }

  invalidateSelectionFile(): void {
    this.clearSelectionCandidate();
    this.emphases.clear();
  }

  private refreshReadingEmphases(mutations = this.observer?.takeRecords() ?? []): void {
    const root = this.target.root;
    if (!mutations.some((mutation) => mutation.type !== "attributes" && root.contains(mutation.target))) return;
    this.emphases.clear();
    if (this.readingSelection) this.readingSelection.range = null;
  }
}

function currentReadingSelection(root: HTMLElement): { text: string; range: Range } | null {
  const selection = root.ownerDocument.getSelection();
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const text = selection.toString();
  return text.trim() ? { text, range } : null;
}
