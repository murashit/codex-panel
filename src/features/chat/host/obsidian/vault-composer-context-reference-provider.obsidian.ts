import { pathToFileURL } from "node:url";
import type { App, EditorPosition, TAbstractFile } from "obsidian";
import { Component, FileView, MarkdownView, TFile } from "obsidian";
import { fileReferencePath } from "../../../../shared/obsidian/file-path.obsidian";
import { retainEditorSelectionEmphasis, type SelectionEmphasis } from "../../../../shared/ui/editor-selection-emphasis.obsidian";
import type {
  ActiveNoteContextReference,
  ComposerContextRange,
  ComposerContextReferenceProvider,
  ComposerContextReferences,
  ComposerSelectionEmphasis,
  SelectionContextReference,
} from "../../application/composer/context-references";
import { createLocalIdSource } from "../../application/local-id-source";
import { readingSelectionEmphases } from "./reading-selection-emphasis.dom";
import { readingSourceSection } from "./reading-source-section.obsidian";
import { displayNameForFile, linktextForFile } from "./vault-note-links.obsidian";

interface SelectionTarget {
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

interface PanelSelectionEmphasis {
  readonly decoration: SelectionEmphasis;
  enabled: boolean;
}

export class VaultComposerContextReferenceProvider implements ComposerContextReferenceProvider {
  private readonly shared: SharedComposerContext;
  private readonly selectionEmphases = new Set<PanelSelectionEmphasis>();
  private readonly lifecycle = new Component();
  private disposed = false;

  constructor(
    private readonly app: App,
    private readonly isForeground: () => boolean,
  ) {
    this.lifecycle.load();
    this.lifecycle.registerEvent(
      app.workspace.on("active-leaf-change", () => {
        this.syncSelectionEmphasisVisibility();
      }),
    );
    const existing = sharedComposerContexts.get(app);
    if (existing) {
      existing.consumers.add(this);
      this.shared = existing;
      existing.tracker.syncCandidateVisibility();
      return;
    }
    const consumers = new Set([this]);
    this.shared = {
      tracker: new VaultComposerContextTracker(app, () => [...consumers].some((provider) => provider.isForeground())),
      consumers,
    };
    sharedComposerContexts.set(app, this.shared);
  }

  contextReferences(detail?: "source-section"): ComposerContextReferences {
    return this.shared.tracker.contextReferences(detail);
  }

  retainSelectionEmphasis(selection: ComposerContextReferences["selection"]): ComposerSelectionEmphasis | null {
    if (this.disposed || !selection) return null;
    const decoration = this.shared.tracker.retainSelectionEmphasis(selection);
    if (!decoration) return null;
    const emphasis = { decoration, enabled: true };
    this.selectionEmphases.add(emphasis);
    decoration.setVisible(this.isForeground());

    let retained = true;
    return {
      setEnabled: (enabled) => {
        if (!retained || emphasis.enabled === enabled) return;
        emphasis.enabled = enabled;
        decoration.setVisible(enabled && this.isForeground());
      },
      release: () => {
        if (!retained) return;
        retained = false;
        this.selectionEmphases.delete(emphasis);
        decoration.release();
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifecycle.unload();
    for (const emphasis of this.selectionEmphases) emphasis.decoration.release();
    this.selectionEmphases.clear();
    this.shared.consumers.delete(this);
    this.shared.tracker.syncCandidateVisibility();
    if (this.shared.consumers.size > 0) return;
    this.shared.tracker.dispose();
    sharedComposerContexts.delete(this.app);
  }

  private syncSelectionEmphasisVisibility(): void {
    const visible = this.isForeground();
    for (const emphasis of this.selectionEmphases) emphasis.decoration.setVisible(emphasis.enabled && visible);
  }
}

interface SharedComposerContext {
  readonly tracker: VaultComposerContextTracker;
  readonly consumers: Set<VaultComposerContextReferenceProvider>;
}

const sharedComposerContexts = new WeakMap<App, SharedComposerContext>();

class VaultComposerContextTracker extends Component {
  private readonly selectionViews = new WeakMap<SelectionContextReference, MarkdownView>();
  private lastMarkdownView: MarkdownView | null = null;
  private readonly selectionIds = createLocalIdSource();
  private selectionTarget: SelectionTarget | null = null;
  private readingSelection: ReadingSelection | null = null;
  private selectionLifecycle: Component | null = null;
  private readingEmphases: ReturnType<typeof readingSelectionEmphases> | null = null;
  private candidateEmphasis: SelectionEmphasis | null = null;
  private readingObserver: MutationObserver | null = null;

  constructor(
    private readonly app: App,
    private readonly isPanelForeground: () => boolean,
  ) {
    super();
    this.load();
  }

  override onload(): void {
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.refreshLastMarkdownView();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.refreshLastMarkdownView();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.syncSelectionTarget();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("window-close", (_workspaceWindow, ownerWindow) => {
        if (this.selectionTarget?.document.defaultView === ownerWindow) {
          this.lastMarkdownView = null;
          this.syncSelectionTarget();
          return;
        }
        this.syncSelectionTarget();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", (_editor, info) => {
        if (info.file === this.selectionTarget?.file) this.invalidateSelectionFile();
      }),
    );
    const invalidateFileSelection = (file: TAbstractFile): void => {
      if (file === this.selectionTarget?.file) this.invalidateSelectionFile();
    };
    this.registerEvent(this.app.vault.on("modify", invalidateFileSelection));
    this.registerEvent(this.app.vault.on("delete", invalidateFileSelection));
    this.registerEvent(this.app.vault.on("rename", invalidateFileSelection));
    this.refreshLastMarkdownView();
    this.captureReadingSelection(false);
    this.captureEditorCandidate();
  }

  syncCandidateVisibility(): void {
    const target = this.selectionTarget;
    const sourceFocused = target?.view.containerEl.contains(target.document.activeElement) ?? false;
    this.candidateEmphasis?.setVisible(this.isPanelForeground() && !sourceFocused);
  }

  contextReferences(detail?: "source-section"): ComposerContextReferences {
    this.syncSelectionTarget();
    this.refreshReadingEmphases();
    const activeFile = this.openActiveFile();
    const noteReference = (file: TFile): ActiveNoteContextReference => {
      const path = fileReferencePath(file);
      return {
        name: path === file.path ? displayNameForFile(file) : file.name,
        path,
        linktext: path === file.path ? linktextForFile(this.app, file) : pathToFileURL(path).href,
      };
    };
    const target = this.selectionTarget;
    return {
      activeNote: activeFile ? noteReference(activeFile) : null,
      selection: target ? this.selectionReference(target, noteReference(target.file), detail) : null,
    };
  }

  private selectionReference(
    target: SelectionTarget,
    note: ActiveNoteContextReference,
    detail?: "source-section",
  ): SelectionContextReference | null {
    if (target.mode === "preview") {
      const reading = this.readingSelection;
      if (!reading) return null;
      const sourceSection =
        detail === "source-section" && reading.range && readingSourceSection(this.app, target.root, reading.range, target.file.path);
      return { ...note, range: null, text: reading.text, selectionId: reading.id, ...(sourceSection && { sourceSection }) };
    }
    const editor = target.view.editor;
    const text = editor.getSelection();
    if (!text.trim()) return null;
    const selection = { ...note, range: editorSelectionRange(editor.getCursor("from"), editor.getCursor("to")), text };
    this.selectionViews.set(selection, target.view);
    return selection;
  }

  retainSelectionEmphasis(selection: NonNullable<ComposerContextReferences["selection"]>): SelectionEmphasis | null {
    this.syncSelectionTarget();
    this.refreshReadingEmphases();
    if (selection.range === null) {
      const reading = this.readingSelection;
      if (
        reading?.id !== selection.selectionId ||
        !this.selectionTarget ||
        fileReferencePath(this.selectionTarget.file) !== selection.path ||
        !reading.range
      )
        return null;
      const emphasis = this.readingEmphases?.retain(reading.range) ?? null;
      if (emphasis) this.releaseCandidateEmphasis();
      return emphasis;
    }
    const view = this.selectionViews.get(selection);
    if (!view?.file || fileReferencePath(view.file) !== selection.path) return null;
    if (!(this.app.vault.getAbstractFileByPath(view.file.path) instanceof TFile)) return null;
    if (view.editor.getRange(selection.range.from, selection.range.to) !== selection.text) return null;

    const emphasis = retainEditorSelectionEmphasis(view.editor, selection.range);
    if (emphasis) this.releaseCandidateEmphasis();
    return emphasis;
  }

  dispose(): void {
    this.unload();
  }

  private refreshLastMarkdownView(): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file) this.lastMarkdownView = view;
    this.syncSelectionTarget();
    this.syncCandidateVisibility();
  }

  private syncSelectionTarget(): void {
    const view = this.validLastMarkdownView();
    const previous = this.selectionTarget;
    const root = view?.previewMode.containerEl;
    const file = view?.file;
    const attached = view?.containerEl.isConnected && this.app.workspace.getLeavesOfType("markdown").some((leaf) => leaf.view === view);
    if (
      previous &&
      attached &&
      previous.view === view &&
      previous.file === file &&
      previous.path === file.path &&
      previous.root === root &&
      previous.document === root.ownerDocument &&
      previous.mode === view.getMode() &&
      (previous.mode !== "preview" || root.isConnected)
    )
      return;

    this.clearSelectionCandidate();
    if (this.selectionLifecycle) this.removeChild(this.selectionLifecycle);
    this.selectionLifecycle = null;
    this.selectionTarget = null;
    this.readingEmphases = null;
    this.readingObserver = null;
    if (!view || !file || !root || !attached || (view.getMode() === "preview" && !root.isConnected)) return;

    const target: SelectionTarget = { view, file, path: file.path, root, document: root.ownerDocument, mode: view.getMode() };
    this.selectionTarget = target;
    const lifecycle = this.addChild(new Component());
    this.selectionLifecycle = lifecycle;
    lifecycle.register(() => {
      this.releaseCandidateEmphasis();
    });
    const emphases = readingSelectionEmphases(root);
    this.readingEmphases = emphases;
    lifecycle.register(() => {
      emphases.dispose();
    });
    lifecycle.registerDomEvent(target.document, "selectionchange", () => {
      if (!this.readingSelection || this.app.workspace.getActiveViewOfType(MarkdownView) !== view) return;
      const selection = target.document.getSelection();
      if (selection?.anchorNode && root.contains(selection.anchorNode) && selection.focusNode && root.contains(selection.focusNode)) {
        const activeElement = target.document.activeElement;
        this.captureReadingSelection(
          activeElement === target.document.body || (activeElement !== null && view.containerEl.contains(activeElement)),
        );
      }
    });
    lifecycle.registerDomEvent(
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
    lifecycle.registerDomEvent(root, "pointerup", () => {
      this.captureReadingSelection(true);
    });
    lifecycle.registerDomEvent(
      root,
      "keydown",
      (event) => {
        if (event.key === "Escape") this.clearSelectionCandidate();
        else if (this.readingSelection) this.captureReadingSelection(false);
      },
      true,
    );
    lifecycle.registerDomEvent(root, "keyup", (event) => {
      const navigation = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key);
      const selecting = (navigation && event.shiftKey) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a");
      if (selecting || (navigation && this.readingSelection !== null)) {
        if (selecting && this.readingSelection?.range === null) this.clearSelectionCandidate();
        this.captureReadingSelection(true);
      }
    });
    lifecycle.registerDomEvent(view.containerEl, "focusin", () => {
      this.releaseCandidateEmphasis();
    });
    lifecycle.registerDomEvent(
      view.containerEl,
      "focusout",
      (event) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- A browser focus target exposing nodeType is a Node, including targets adopted across view windows.
        if (event.relatedTarget && "nodeType" in event.relatedTarget && view.containerEl.contains(event.relatedTarget as Node)) return;
        if (this.readingSelection) this.captureReadingSelection(false);
        const range = this.readingSelection?.range;
        if (range && !this.candidateEmphasis) this.candidateEmphasis = this.readingEmphases?.retain(range) ?? null;
        this.captureEditorCandidate();
        this.syncCandidateVisibility();
      },
      true,
    );
    // Public workspace events do not specify a mode-change notification. Revalidate
    // this view on DOM changes without treating ordinary preview rendering as expiry.
    const viewWindow = target.document.defaultView;
    if (!viewWindow) return;
    const observer = new viewWindow.MutationObserver((mutations) => {
      this.refreshReadingEmphases(mutations);
      this.syncSelectionTarget();
    });
    observer.observe(view.containerEl, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    this.readingObserver = observer;
    lifecycle.register(() => {
      observer.disconnect();
    });
  }

  private captureReadingSelection(clearEmpty: boolean): void {
    this.syncSelectionTarget();
    const target = this.selectionTarget;
    if (target?.mode !== "preview") return;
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
    this.candidateEmphasis = this.readingEmphases?.retain(captured) ?? null;
    this.syncCandidateVisibility();
  }

  private captureEditorCandidate(): void {
    this.syncSelectionTarget();
    const target = this.selectionTarget;
    if (!target || target.mode === "preview") return;
    this.releaseCandidateEmphasis();
    const editor = target.view.editor;
    if (!editor.getSelection().trim()) return;
    this.candidateEmphasis = retainEditorSelectionEmphasis(editor, editorSelectionRange(editor.getCursor("from"), editor.getCursor("to")), {
      untilSelectionChanges: true,
    });
    this.syncCandidateVisibility();
  }

  private releaseCandidateEmphasis(): void {
    this.candidateEmphasis?.release();
    this.candidateEmphasis = null;
  }

  private clearSelectionCandidate(): void {
    this.releaseCandidateEmphasis();
    this.readingSelection = null;
  }

  private invalidateSelectionFile(): void {
    this.clearSelectionCandidate();
    this.readingEmphases?.clear();
  }

  private refreshReadingEmphases(mutations = this.readingObserver?.takeRecords() ?? []): void {
    const root = this.selectionTarget?.root;
    if (!root || !mutations.some((mutation) => mutation.type !== "attributes" && root.contains(mutation.target))) return;
    this.readingEmphases?.clear();
    if (this.readingSelection) this.readingSelection.range = null;
  }

  private openActiveFile(): TFile | null {
    const file = this.app.workspace.getActiveFile();
    if (!file || this.app.vault.getAbstractFileByPath(file.path) !== file) return null;
    let openFile: TFile | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof FileView && leaf.view.file === file) openFile = file;
    });
    return openFile;
  }

  private validLastMarkdownView(): MarkdownView | null {
    const view = this.lastMarkdownView;
    if (!view?.file) return null;
    return this.app.vault.getAbstractFileByPath(view.file.path) instanceof TFile ? view : null;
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

function editorSelectionRange(from: EditorPosition, to: EditorPosition): ComposerContextRange {
  return {
    from: { line: from.line, ch: from.ch },
    to: { line: to.line, ch: to.ch },
  };
}
