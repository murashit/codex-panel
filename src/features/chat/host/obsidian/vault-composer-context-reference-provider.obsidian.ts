import { pathToFileURL } from "node:url";
import type { App, TAbstractFile } from "obsidian";
import { Component, FileView, MarkdownView, TFile } from "obsidian";
import { fileReferencePath } from "../../../../shared/obsidian/file-path.obsidian";
import { retainEditorSelectionEmphasis, type SelectionEmphasis } from "../../../../shared/ui/editor-selection-emphasis.obsidian";
import type {
  ActiveNoteContextReference,
  ComposerContextReferenceProvider,
  ComposerContextReferences,
  ComposerSelectionEmphasis,
  SelectionContextReference,
} from "../../application/composer/context-references";
import { createLocalIdSource } from "../../application/local-id-source";
import { SelectionBinding, type SelectionTarget } from "./selection-binding.obsidian";
import { displayNameForFile, linktextForFile } from "./vault-note-links.obsidian";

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
  private binding: SelectionBinding | null = null;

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
        if (this.binding?.target.document.defaultView === ownerWindow) {
          this.lastMarkdownView = null;
          this.syncSelectionTarget();
          return;
        }
        this.syncSelectionTarget();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", (_editor, info) => {
        if (info.file === this.binding?.target.file) this.binding.invalidateSelectionFile();
      }),
    );
    const invalidateFileSelection = (file: TAbstractFile): void => {
      if (file === this.binding?.target.file) this.binding.invalidateSelectionFile();
    };
    this.registerEvent(this.app.vault.on("modify", invalidateFileSelection));
    this.registerEvent(this.app.vault.on("delete", invalidateFileSelection));
    this.registerEvent(this.app.vault.on("rename", invalidateFileSelection));
    this.refreshLastMarkdownView();
    this.binding?.captureReadingSelection(false);
    this.binding?.captureEditorCandidate();
  }

  syncCandidateVisibility(): void {
    this.binding?.syncCandidateVisibility();
  }

  contextReferences(detail?: "source-section"): ComposerContextReferences {
    this.syncSelectionTarget();
    const activeFile = this.openActiveFile();
    const noteReference = (file: TFile): ActiveNoteContextReference => {
      const path = fileReferencePath(file);
      return {
        name: path === file.path ? displayNameForFile(file) : file.name,
        path,
        linktext: path === file.path ? linktextForFile(this.app, file) : pathToFileURL(path).href,
      };
    };
    const binding = this.binding;
    const selection = binding?.selectionReference(noteReference(binding.target.file), detail) ?? null;
    if (binding && selection?.range) this.selectionViews.set(selection, binding.target.view);
    return { activeNote: activeFile ? noteReference(activeFile) : null, selection };
  }

  retainSelectionEmphasis(selection: SelectionContextReference): SelectionEmphasis | null {
    this.syncSelectionTarget();
    const emphasis =
      selection.range === null ? (this.binding?.retainReadingEmphasis(selection) ?? null) : this.retainEditorEmphasis(selection);
    if (emphasis) this.binding?.releaseCandidateEmphasis();
    return emphasis;
  }

  private retainEditorEmphasis(selection: Exclude<SelectionContextReference, { range: null }>) {
    const view = this.selectionViews.get(selection);
    if (
      !view?.file ||
      fileReferencePath(view.file) !== selection.path ||
      !(this.app.vault.getAbstractFileByPath(view.file.path) instanceof TFile)
    )
      return null;
    if (view.editor.getRange(selection.range.from, selection.range.to) !== selection.text) return null;
    return retainEditorSelectionEmphasis(view.editor, selection.range);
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
    const next = this.currentSelectionTarget();
    const previous = this.binding;
    if (previous && next && previous.matches(next)) return;
    this.binding = null;
    if (previous) this.removeChild(previous);
    if (!next) return;
    const binding: SelectionBinding = new SelectionBinding(next, this.app, this.selectionIds, this.isPanelForeground, () => {
      this.syncSelectionTarget();
      return this.binding === binding;
    });
    try {
      this.addChild(binding);
      this.binding = binding;
    } catch (error) {
      this.removeChild(binding);
      throw error;
    }
  }

  private currentSelectionTarget(): SelectionTarget | null {
    const view = this.validLastMarkdownView();
    const file = view?.file;
    if (!view || !file || !view.containerEl.isConnected) return null;
    if (!this.app.workspace.getLeavesOfType("markdown").some((leaf) => leaf.view === view)) return null;
    const root = view.previewMode.containerEl;
    const mode = view.getMode();
    if (mode === "preview" && !root.isConnected) return null;
    return { view, file, path: file.path, root, document: root.ownerDocument, mode };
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
