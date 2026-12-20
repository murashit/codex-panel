import type { App } from "obsidian";
import { Component, getAllTags, stripHeadingForLink, type TFile } from "obsidian";
import type { VaultFileReference } from "../../../../domain/input/input";
import { normalizedUniqueTags } from "../../../../domain/notes/tags";
import { fileReferencePath } from "../../../../shared/obsidian/file-path.obsidian";
import type { NoteCandidate, NoteCandidateProvider } from "../../application/composer/note-context";
import { configuredDailyNoteReferences } from "./vault-daily-note-references.obsidian";
import { displayNameForFile, linktextForFile } from "./vault-note-links.obsidian";

interface SharedCandidateCatalog {
  readonly catalog: VaultNoteCandidateCatalog;
  consumers: number;
}

const candidateCatalogs = new WeakMap<App, SharedCandidateCatalog>();

export class VaultNoteCandidateProvider implements NoteCandidateProvider {
  private readonly shared: SharedCandidateCatalog;
  private disposed = false;

  constructor(private readonly app: App) {
    const existing = candidateCatalogs.get(app);
    if (existing) {
      existing.consumers += 1;
      this.shared = existing;
      return;
    }
    this.shared = { catalog: new VaultNoteCandidateCatalog(app), consumers: 1 };
    candidateCatalogs.set(app, this.shared);
  }

  candidates(): readonly NoteCandidate[] {
    return this.shared.catalog.candidates();
  }

  recentNotes(): NoteCandidate[] {
    return this.app.workspace.getLastOpenFiles().flatMap((path) => {
      const file = this.app.vault.getFileByPath(path);
      return file ? [candidate(this.app, file)] : [];
    });
  }

  headingTarget(target: string) {
    const file = this.app.metadataCache.getFirstLinkpathDest(target, "");
    if (!file) return null;
    const headings = this.app.metadataCache.getFileCache(file)?.headings ?? [];
    return {
      path: file.path,
      linktext: linktextForFile(this.app, file),
      headings: headings.map(({ heading, level }) => ({ heading, level, linkHeading: stripHeadingForLink(heading) })),
    };
  }

  dailyNoteReferences(): ReturnType<NoteCandidateProvider["dailyNoteReferences"]> {
    return configuredDailyNoteReferences(this.app);
  }

  tags(): readonly string[] {
    return this.shared.catalog.tags();
  }

  resolveFileReference(target: string): VaultFileReference | null {
    const file = this.app.metadataCache.getFirstLinkpathDest(target, "");
    return file ? { name: file.basename, path: fileReferencePath(file) } : null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.shared.consumers -= 1;
    if (this.shared.consumers > 0) return;
    this.shared.catalog.unload();
    candidateCatalogs.delete(this.app);
  }
}

class VaultNoteCandidateCatalog extends Component {
  private cachedTags: string[] | null = null;
  private projectedCandidates: NoteCandidate[] | null = null;

  constructor(private readonly app: App) {
    super();
    this.load();
  }

  override onload(): void {
    const invalidate = (): void => {
      this.cachedTags = null;
      this.projectedCandidates = null;
    };
    this.registerEvent(this.app.vault.on("create", invalidate));
    this.registerEvent(this.app.vault.on("delete", invalidate));
    this.registerEvent(this.app.vault.on("rename", invalidate));
    this.registerEvent(this.app.vault.on("modify", invalidate));
    this.registerEvent(this.app.metadataCache.on("changed", invalidate));
    this.registerEvent(this.app.metadataCache.on("deleted", invalidate));
  }

  candidates(): readonly NoteCandidate[] {
    return (this.projectedCandidates ??= this.app.vault.getFiles().map((file) => candidate(this.app, file)));
  }

  tags(): readonly string[] {
    return (this.cachedTags ??= normalizedUniqueTags(
      this.app.vault.getFiles().flatMap((file) => {
        const cache = this.app.metadataCache.getFileCache(file);
        return cache ? (getAllTags(cache) ?? []) : [];
      }),
    ));
  }
}

function candidate(app: App, file: TFile): NoteCandidate {
  return {
    basename: file.basename,
    displayName: displayNameForFile(file),
    path: file.path,
    mtime: file.stat.mtime,
    linktext: linktextForFile(app, file),
  };
}
