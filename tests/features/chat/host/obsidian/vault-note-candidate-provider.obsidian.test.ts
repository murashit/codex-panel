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

  it("builds note candidates from markdown files", () => {
    const app = appFixture({
      files: [
        { basename: "Alpha", path: "notes/Alpha.md", stat: { mtime: 100 } },
        { basename: "Beta", path: "Beta.md", stat: { mtime: 200 } },
        { basename: "Daily", path: "Personal/Daily Notes/Daily.md", stat: { mtime: 300 } },
        { basename: "Projects", path: "Bases/Projects.base", stat: { mtime: 400 } },
        { basename: "Paper", path: "References/Paper.pdf", stat: { mtime: 500 } },
        { basename: "Diagram", path: "Assets/Diagram.png", stat: { mtime: 600 } },
        { basename: "LICENSE", path: "Attachments/LICENSE", stat: { mtime: 700 } },
      ],
      lastOpenFiles: ["Beta.md"],
      linktexts: new Map([
        ["notes/Alpha.md", "Alpha"],
        ["Personal/Daily Notes/Daily.md", "Personal/Daily Notes/Daily"],
        ["Bases/Projects.base", "Bases/Projects"],
        ["References/Paper.pdf", "References/Paper"],
        ["Assets/Diagram.png", "Assets/Diagram.png"],
        ["Attachments/LICENSE", "Attachments/LICENSE"],
      ]),
      headings: new Map([["Beta.md", [{ heading: "Overview", level: 1 }]]]),
    });
    const provider = new VaultNoteCandidateProvider(app);

    expect(provider.candidates()).toEqual([
      { basename: "Alpha", displayName: "Alpha", path: "notes/Alpha.md", mtime: 100, linktext: "Alpha", headings: [], recentIndex: null },
      {
        basename: "Beta",
        displayName: "Beta",
        path: "Beta.md",
        mtime: 200,
        linktext: "Beta",
        headings: [{ heading: "Overview", linkHeading: "Overview", level: 1 }],
        recentIndex: 0,
      },
      {
        basename: "Daily",
        displayName: "Daily",
        path: "Personal/Daily Notes/Daily.md",
        mtime: 300,
        linktext: "Personal/Daily Notes/Daily",
        headings: [],
        recentIndex: null,
      },
      {
        basename: "Projects",
        displayName: "Projects.base",
        path: "Bases/Projects.base",
        mtime: 400,
        linktext: "Bases/Projects.base",
        headings: [],
        recentIndex: null,
      },
      {
        basename: "Paper",
        displayName: "Paper.pdf",
        path: "References/Paper.pdf",
        mtime: 500,
        linktext: "References/Paper.pdf",
        headings: [],
        recentIndex: null,
      },
      {
        basename: "Diagram",
        displayName: "Diagram.png",
        path: "Assets/Diagram.png",
        mtime: 600,
        linktext: "Assets/Diagram.png",
        headings: [],
        recentIndex: null,
      },
      {
        basename: "LICENSE",
        displayName: "LICENSE",
        path: "Attachments/LICENSE",
        mtime: 700,
        linktext: "Attachments/LICENSE",
        headings: [],
        recentIndex: null,
      },
    ]);
  });

  it("caches file candidates with an empty source path", () => {
    const getFiles = vi.fn(() => vaultFiles([{ basename: "Alpha", path: "notes/Alpha.md", stat: { mtime: 100 } }]));
    const fileToLinktext = vi.fn((file: TFile, sourcePath: string) => `${sourcePath}:${file.basename}`);
    const provider = new VaultNoteCandidateProvider(appFixture({ getFiles, fileToLinktext }));
    expect(provider.candidates()[0]?.linktext).toBe(":Alpha");
    expect(provider.candidates()[0]?.linktext).toBe(":Alpha");
    expect(getFiles).toHaveBeenCalledOnce();
    expect(fileToLinktext).toHaveBeenCalledOnce();
  });

  it("updates recent-file order after navigation without rereading the vault metadata", () => {
    const recent = ["Alpha.md"];
    const app = appFixture({
      files: [
        { basename: "Alpha", path: "Alpha.md", stat: { mtime: 1 } },
        { basename: "Beta", path: "Beta.md", stat: { mtime: 2 } },
      ],
      lastOpenFiles: recent,
    });
    const resolveLink = vi.spyOn(app.metadataCache, "fileToLinktext");
    const readMetadata = vi.spyOn(app.metadataCache, "getFileCache");
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.candidates().map((note) => note.recentIndex)).toEqual([0, null]);
    recent[0] = "Beta.md";
    resolveLink.mockImplementation((file) => file.path);
    app.triggerEvent("workspace", "file-open");
    app.triggerEvent("workspace", "active-leaf-change");
    expect(provider.candidates().map((note) => note.recentIndex)).toEqual([null, 0]);
    expect(readMetadata).toHaveBeenCalledTimes(2);
    expect(provider.candidates()[0]?.linktext).toBe("Alpha.md");
    expect(resolveLink).toHaveBeenCalledTimes(4);
    app.triggerEvent("metadata", "changed");
    provider.candidates();
    expect(readMetadata).toHaveBeenCalledTimes(4);
    expect(resolveLink).toHaveBeenCalledTimes(6);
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
    expect(app.registeredEventNames("vault")).toContain("create");
    expect(app.registeredEventNames("metadata")).toContain("changed");
    expect(app.registeredEventNames("workspace")).toContain("file-open");

    second.dispose();
    expect(app.registeredEventNames("vault")).toEqual([]);
    expect(app.registeredEventNames("metadata")).toEqual([]);
    expect(app.registeredEventNames("workspace")).toEqual([]);

    const reopened = new VaultNoteCandidateProvider(app);
    onTestFinished(() => reopened.dispose());
    expect(reopened.candidates().map((candidate) => candidate.path)).toEqual(["Alpha.md"]);
    files = vaultFiles([
      { basename: "Alpha", path: "Alpha.md", stat: { mtime: 1 } },
      { basename: "Beta", path: "Beta.md", stat: { mtime: 2 } },
    ]);
    app.triggerEvent("vault", "create");
    expect(reopened.candidates().map((candidate) => candidate.path)).toEqual(["Alpha.md", "Beta.md"]);
  });

  it("resolves wikilinks through metadata cache", () => {
    const linked = tFile("notes/Alpha.md", "Alpha");
    const direct = tFile("Alpha.md", "Alpha direct");
    const getFirstLinkpathDest = vi.fn(() => linked);
    const app = appFixture({
      getFirstLinkpathDest,
      abstractFiles: new Map([["Alpha.md", direct]]),
    });
    const provider = new VaultNoteCandidateProvider(app);

    expect(provider.resolveFileReference("Alpha")).toEqual({ name: "Alpha", path: "notes/Alpha.md" });
    expect(getFirstLinkpathDest).toHaveBeenCalledWith("Alpha", "");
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

  it("resolves non-markdown wikilinks through Obsidian metadata", () => {
    const linked = tFile("Bases/Projects.base", "Projects");
    const getFirstLinkpathDest = vi.fn(() => linked);
    const app = appFixture({
      getFirstLinkpathDest,
    });
    const provider = new VaultNoteCandidateProvider(app);

    expect(provider.resolveFileReference("Bases/Projects.base")).toEqual({
      name: "Projects",
      path: "Bases/Projects.base",
    });
    expect(getFirstLinkpathDest).toHaveBeenCalledWith("Bases/Projects.base", "");
  });
});

type AppFixtureEventSource = "vault" | "metadata" | "workspace";

interface AppFixture extends App {
  registeredEventNames(source: AppFixtureEventSource): string[];
  triggerEvent(source: AppFixtureEventSource, name: string): void;
}

function appFixture(
  options: {
    linkDestination?: TFile | null;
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
    registeredEventNames: (source: AppFixtureEventSource) => refs.filter((event) => event.source === source).map((event) => event.name),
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
      getFirstLinkpathDest: options.getFirstLinkpathDest ?? (() => options.linkDestination ?? null),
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
