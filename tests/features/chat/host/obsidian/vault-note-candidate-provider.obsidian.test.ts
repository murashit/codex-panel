// @vitest-environment jsdom

import { type App, type EventRef, TFile } from "obsidian";
import * as dailyNotesInterface from "obsidian-daily-notes-interface";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { configuredDailyNoteReferences } from "../../../../../src/features/chat/host/obsidian/vault-daily-note-references.obsidian";
import { VaultNoteCandidateProvider } from "../../../../../src/features/chat/host/obsidian/vault-note-candidate-provider.obsidian";
import { TExternalFile } from "../../../../mocks/obsidian";
import { createInput } from "../../support/composer-input-fixture";

describe("VaultNoteCandidateProvider", () => {
  beforeEach(() => {
    vi.spyOn(dailyNotesInterface, "appHasDailyNotesPluginLoaded").mockReturnValue(false);
    vi.spyOn(dailyNotesInterface, "getDailyNoteSettings").mockReturnValue({ format: "", folder: "", template: "" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps optional daily-note integration failures out of composer suggestions", () => {
    vi.mocked(dailyNotesInterface.appHasDailyNotesPluginLoaded).mockImplementation(() => {
      throw new Error("Daily Notes API unavailable");
    });

    expect(configuredDailyNoteReferences(appFixture())).toEqual([]);
  });

  it("builds relative references from the configured daily-note folder and format", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 10, 12));
    vi.mocked(dailyNotesInterface.appHasDailyNotesPluginLoaded).mockReturnValue(true);
    vi.mocked(dailyNotesInterface.getDailyNoteSettings).mockReturnValue({
      folder: "Journal",
      format: "YYYY/MM/YYYY-MM-DD",
      template: "",
    });
    const existingToday = tFile("Journal/2026/07/2026-07-10.md", "2026-07-10");
    const app = appFixture({
      abstractFiles: new Map([[existingToday.path, existingToday]]),
      fileToLinktext: (file, sourcePath, omitExtension) =>
        file === existingToday && sourcePath === "" && omitExtension ? "2026-07-10" : file.path,
      getFirstLinkpathDest: (target) => (target === "2026-07-10" ? existingToday : null),
    });
    const { input, edit, sessionActor, insertFirstSuggestion, prepareInput } = createInput({
      noteCandidateProvider: new VaultNoteCandidateProvider(app),
    });
    edit("Inspect @to");
    expect(sessionActor.getSnapshot().context.composer.suggestions.map(({ display, detail }) => [display, detail])).toEqual([
      ["Today · 2026-07-10", existingToday.path],
      ["Tomorrow · 2026-07-11", "Journal/2026/07/2026-07-11.md"],
    ]);
    insertFirstSuggestion();
    expect(input.draft).toBe("Inspect [[2026-07-10]]");
    expect(prepareInput(input.draft).input).toContainEqual({
      type: "fileReference",
      name: existingToday.basename,
      path: existingToday.path,
    });
    edit("@tomorrow");
    insertFirstSuggestion();
    expect(input.draft).toBe("[[Journal/2026/07/2026-07-11]]");
    edit("Review @yesterday");
    expect(sessionActor.getSnapshot().context.composer.suggestions[0]).toMatchObject({
      display: "Yesterday · 2026-07-09",
      detail: "Journal/2026/07/2026-07-09.md",
    });
    insertFirstSuggestion();
    expect(input.draft).toBe("Review [[Journal/2026/07/2026-07-09]]");
  });

  it("preserves link text and file extensions in composer candidates", () => {
    const app = appFixture({
      files: [
        { basename: "Daily", path: "Work/Daily.md", stat: { mtime: 100 } },
        { basename: "Paper", path: "References/Paper.pdf", stat: { mtime: 200 } },
        { basename: "Diagram", path: "Assets/Diagram.png", stat: { mtime: 300 } },
        { basename: "LICENSE", path: "Attachments/LICENSE", stat: { mtime: 400 } },
      ],
      linktexts: new Map([
        ["Work/Daily.md", "Work/Daily"],
        ["References/Paper.pdf", "Paper"],
        ["Assets/Diagram.png", "Assets/Diagram.png"],
      ]),
    });
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.candidates().map(({ displayName, linktext }) => [displayName, linktext])).toEqual([
      ["Daily", "Work/Daily"],
      ["Paper.pdf", "Paper.pdf"],
      ["Diagram.png", "Assets/Diagram.png"],
      ["LICENSE", "Attachments/LICENSE"],
    ]);
  });

  it("updates recent-file order after navigation without rereading the vault metadata", () => {
    const recent = ["Alpha.md"];
    const headings = new Map<string, { heading: string; level: number }[]>();
    const app = appFixture({
      files: [
        { basename: "Alpha", path: "Alpha.md", stat: { mtime: 1 } },
        { basename: "Beta", path: "Beta.md", stat: { mtime: 2 } },
      ],
      lastOpenFiles: recent,
      headings,
    });
    const readMetadata = vi.spyOn(app.metadataCache, "getFileCache");
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.candidates().map((note) => note.recentIndex)).toEqual([0, null]);
    readMetadata.mockClear();
    recent[0] = "Beta.md";
    app.triggerEvent("workspace", "file-open");
    expect(provider.candidates().map((note) => note.recentIndex)).toEqual([null, 0]);
    expect(readMetadata).not.toHaveBeenCalled();

    headings.set("Alpha.md", [{ heading: "New section", level: 1 }]);
    app.triggerEvent("metadata", "changed");
    expect(provider.candidates()[0]?.headings).toMatchObject([{ heading: "New section" }]);
  });

  it("returns normalized Obsidian tag candidates from file metadata", () => {
    const app = appFixture({
      files: [
        { basename: "Alpha", path: "Alpha.md", stat: { mtime: 1 } },
        { basename: "Beta", path: "Beta.md", stat: { mtime: 2 } },
      ],
      tags: new Map([
        ["Alpha.md", { inline: ["#project/codex", "#daily"], frontmatter: ["web"] }],
        ["Beta.md", ["#DAILY"]],
      ]),
    });
    const provider = new VaultNoteCandidateProvider(app);

    expect(provider.tags()).toEqual(["daily", "project/codex", "web"]);
  });

  it("shares candidate caches and event subscriptions across panel providers", () => {
    let files = vaultFiles([{ basename: "Alpha", path: "Alpha.md", stat: { mtime: 1 } }]);
    const getFiles = vi.fn(() => files);
    const app = appFixture({ getFiles });
    const first = new VaultNoteCandidateProvider(app);
    const second = new VaultNoteCandidateProvider(app);

    first.candidates();
    second.candidates();
    first.dispose();

    expect(getFiles).toHaveBeenCalledOnce();
    files = vaultFiles([
      { basename: "Alpha", path: "Alpha.md", stat: { mtime: 1 } },
      { basename: "Beta", path: "Beta.md", stat: { mtime: 2 } },
    ]);
    app.triggerEvent("vault", "create");
    expect(second.candidates().map((candidate) => candidate.path)).toEqual(["Alpha.md", "Beta.md"]);
    second.dispose();
    expect(app.listenerCount()).toBe(0);

    files = vaultFiles([{ basename: "Gamma", path: "Gamma.md", stat: { mtime: 3 } }]);
    const reopened = new VaultNoteCandidateProvider(app);
    onTestFinished(() => reopened.dispose());
    expect(reopened.candidates().map((candidate) => candidate.path)).toEqual(["Gamma.md"]);
  });

  it("sends real paths for externally resolved wikilinks", () => {
    const external = new TExternalFile("file:/outside/Target.md") as unknown as TFile;
    const app = appFixture({
      getFirstLinkpathDest: (target) => (target === "Target" ? external : null),
      abstractFiles: new Map([[external.path, external]]),
    });
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.resolveFileReference("Target")).toEqual({ name: "Target", path: "/outside/Target.md" });
    expect(provider.resolveFileReference("/outside/Target.md")).toBeNull();
    expect(provider.resolveFileReference("file:///outside/Target.md")).toBeNull();
  });

  it("uses the vault-wide resolution of non-Markdown references even when a file exists at the typed path", () => {
    const direct = tFile("Projects.base", "Projects");
    const linked = tFile("Bases/Projects.base", "Projects");
    const provider = new VaultNoteCandidateProvider(
      appFixture({
        getFirstLinkpathDest: (target, source) => (target === direct.path && source === "" ? linked : null),
        abstractFiles: new Map([[direct.path, direct]]),
      }),
    );
    onTestFinished(() => provider.dispose());
    expect(provider.resolveFileReference("Projects.base")).toEqual({ name: "Projects", path: "Bases/Projects.base" });
  });
});

type AppFixtureEventSource = "vault" | "metadata" | "workspace";

interface AppFixture extends App {
  listenerCount(): number;
  triggerEvent(source: AppFixtureEventSource, name: string): void;
}

function appFixture(
  options: {
    getFirstLinkpathDest?: (target: string, sourcePath: string) => TFile | null;
    lastOpenFiles?: string[];
    files?: { basename: string; path: string; stat: { mtime: number } }[];
    getFiles?: () => TFile[];
    abstractFiles?: Map<string, TFile>;
    linktexts?: Map<string, string>;
    fileToLinktext?: (file: TFile, sourcePath: string, omitMdExtension?: boolean) => string;
    headings?: Map<string, { heading: string; level: number }[]>;
    tags?: Map<string, string[] | { inline?: string[]; frontmatter?: string[] }>;
  } = {},
): AppFixture {
  const refs: { source: AppFixtureEventSource; name: string; callback: () => void; ref: EventRef }[] = [];
  const offref =
    (source: AppFixtureEventSource) =>
    (ref: EventRef): void => {
      const index = refs.findIndex((event) => event.source === source && event.ref === ref);
      if (index !== -1) refs.splice(index, 1);
    };
  const on =
    (source: AppFixtureEventSource) =>
    (name: string, callback: () => void): EventRef => {
      const ref = {
        id: `${source}:${name}:${refs.length.toString()}`,
        __obsidianMockCleanup: () => offref(source)(ref as unknown as EventRef),
      } as unknown as EventRef;
      refs.push({ source, name, callback, ref });
      return ref;
    };
  return {
    listenerCount: () => refs.length,
    triggerEvent: (source: AppFixtureEventSource, name: string) => {
      for (const event of refs.filter((ref) => ref.source === source && ref.name === name)) {
        event.callback();
      }
    },
    workspace: {
      on: on("workspace"),
      offref: offref("workspace"),
      getLastOpenFiles: () => options.lastOpenFiles ?? [],
    },
    metadataCache: {
      on: on("metadata"),
      offref: offref("metadata"),
      getFirstLinkpathDest: options.getFirstLinkpathDest ?? (() => null),
      fileToLinktext:
        options.fileToLinktext ??
        ((file: TFile, _sourcePath: string, omitMdExtension?: boolean) =>
          options.linktexts?.get(file.path) ?? (omitMdExtension === true ? file.path.replace(/\.md$/i, "") : file.path)),
      getFileCache: (file: TFile) => ({
        headings: options.headings?.get(file.path) ?? [],
        tags: tagFixtureForPath(options.tags, file.path).inline.map((tag) => ({ tag })),
        frontmatter: { tags: tagFixtureForPath(options.tags, file.path).frontmatter },
      }),
    },
    vault: {
      on: on("vault"),
      offref: offref("vault"),
      getFiles: options.getFiles ?? (() => vaultFiles(options.files ?? [])),
      getAbstractFileByPath: (path: string) => options.abstractFiles?.get(path) ?? null,
    },
  } as unknown as AppFixture;
}

function tFile(path: string, basename: string): TFile {
  const name = path.split("/").pop() ?? path;
  const extensionStart = name.lastIndexOf(".");
  const extension = extensionStart === -1 ? "" : name.slice(extensionStart + 1);
  return Object.assign(new TFile(), { path, basename, extension, name });
}

function tagFixtureForPath(
  tags: Map<string, string[] | { inline?: string[]; frontmatter?: string[] }> | undefined,
  path: string,
): { inline: string[]; frontmatter: string[] } {
  const value = tags?.get(path);
  if (!value) return { inline: [], frontmatter: [] };
  return Array.isArray(value) ? { inline: value, frontmatter: [] } : { inline: value.inline ?? [], frontmatter: value.frontmatter ?? [] };
}

function vaultFiles(files: { basename: string; path: string; stat: { mtime: number } }[]): TFile[] {
  return files.map((file) => Object.assign(tFile(file.path, file.basename), { stat: file.stat }));
}
