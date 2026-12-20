// @vitest-environment jsdom

import type { App } from "obsidian";
import * as dailyNotesInterface from "obsidian-daily-notes-interface";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { configuredDailyNoteReferences } from "../../../../../src/features/chat/host/obsidian/vault-daily-note-references.obsidian";
import { VaultNoteCandidateProvider } from "../../../../../src/features/chat/host/obsidian/vault-note-candidate-provider.obsidian";
import { TExternalFile, TFile } from "../../../../mocks/obsidian";
import { createInput } from "../../support/composer-input-fixture";

describe("VaultNoteCandidateProvider", () => {
  beforeEach(() => {
    vi.spyOn(dailyNotesInterface, "appHasDailyNotesPluginLoaded").mockReturnValue(false);
    vi.spyOn(dailyNotesInterface, "getDailyNoteSettings").mockReturnValue({ format: "", folder: "", template: "" });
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
    const existingToday = new TFile("Journal/2026/07/2026-07-10.md");
    const app = appFixture({
      lookupFiles: [existingToday],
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
      name: "2026-07-10",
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
      getFiles: () => [
        candidateFile("Work/Daily.md", 100),
        candidateFile("References/Paper.pdf", 200),
        candidateFile("Assets/Diagram.png", 300),
        candidateFile("Attachments/LICENSE", 400),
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
    const recent = ["gone.md", "Alpha.md"];
    const app = appFixture({
      lookupFiles: [candidateFile("Alpha.md", 1), candidateFile("Beta.md", 2)],
      lastOpenFiles: recent,
    });
    const readMetadata = vi.spyOn(app.metadataCache, "getFileCache");
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.recentNotes().map((file) => file.path)).toEqual(["Alpha.md"]);
    recent.unshift("Beta.md");
    expect(provider.recentNotes().map((file) => file.path)).toEqual(["Beta.md", "Alpha.md"]);
    expect(readMetadata).not.toHaveBeenCalled();
  });

  it("refreshes tag suggestions when note metadata changes", () => {
    const app = appFixture({ getFiles: () => [candidateFile("Plan.md", 1)] });
    const cache = vi.spyOn(app.metadataCache, "getFileCache").mockReturnValue(null);
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.tags()).toEqual([]);
    cache.mockReturnValue({ frontmatter: { tags: ["plan"] } });
    app.triggerEvent("metadata", "changed");
    expect(provider.tags()).toEqual(["plan"]);
  });

  it("shares candidate caches and event subscriptions across panel providers", () => {
    let files = [candidateFile("Alpha.md", 1)];
    const getFiles = vi.fn(() => files);
    const app = appFixture({ getFiles });
    const first = new VaultNoteCandidateProvider(app);
    const second = new VaultNoteCandidateProvider(app);

    first.candidates();
    second.candidates();
    first.dispose();

    expect(getFiles).toHaveBeenCalledOnce();
    files = [candidateFile("Alpha.md", 1), candidateFile("Beta.md", 2)];
    app.triggerEvent("vault", "create");
    expect(second.candidates().map((candidate) => candidate.path)).toEqual(["Alpha.md", "Beta.md"]);
    second.dispose();
    expect(app.listenerCount()).toBe(0);

    files = [candidateFile("Gamma.md", 3)];
    const reopened = new VaultNoteCandidateProvider(app);
    onTestFinished(() => reopened.dispose());
    expect(reopened.candidates().map((candidate) => candidate.path)).toEqual(["Gamma.md"]);
  });

  it("sends real paths for externally resolved wikilinks", () => {
    const external = new TExternalFile("file:/outside/Target.md");
    const app = appFixture({
      getFirstLinkpathDest: (target) => (target === "Target" ? external : null),
      lookupFiles: [external],
    });
    const provider = new VaultNoteCandidateProvider(app);
    onTestFinished(() => provider.dispose());
    expect(provider.resolveFileReference("Target")).toEqual({ name: "Target", path: "/outside/Target.md" });
    expect(provider.resolveFileReference("/outside/Target.md")).toBeNull();
    expect(provider.resolveFileReference("file:///outside/Target.md")).toBeNull();
  });

  it("uses the vault-wide resolution of non-Markdown references even when a file exists at the typed path", () => {
    const direct = new TFile("Projects.base");
    const linked = new TFile("Bases/Projects.base");
    const provider = new VaultNoteCandidateProvider(
      appFixture({
        getFirstLinkpathDest: (target, source) => (target === direct.path && source === "" ? linked : null),
        lookupFiles: [direct],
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
    getFiles?: () => ReturnType<typeof candidateFile>[];
    lookupFiles?: TFile[];
    linktexts?: Map<string, string>;
    fileToLinktext?: (file: TFile, sourcePath: string, omitMdExtension?: boolean) => string;
  } = {},
): AppFixture {
  type Listener = { source: AppFixtureEventSource; name: string; callback: () => void };
  const listeners = new Set<Listener>();
  const events = (source: AppFixtureEventSource) => ({
    on(name: string, callback: () => void) {
      const listener = { source, name, callback, __obsidianMockCleanup: () => listeners.delete(listener) };
      listeners.add(listener);
      return listener;
    },
    offref(listener: Listener) {
      if (listener.source === source) listeners.delete(listener);
    },
  });
  return {
    listenerCount: () => listeners.size,
    triggerEvent: (source: AppFixtureEventSource, name: string) => {
      for (const listener of [...listeners].filter((entry) => entry.source === source && entry.name === name)) {
        listener.callback();
      }
    },
    workspace: {
      ...events("workspace"),
      getLastOpenFiles: () => options.lastOpenFiles ?? [],
    },
    metadataCache: {
      ...events("metadata"),
      getFirstLinkpathDest: options.getFirstLinkpathDest ?? (() => null),
      fileToLinktext:
        options.fileToLinktext ??
        ((file: TFile, _sourcePath: string, omitMdExtension?: boolean) =>
          options.linktexts?.get(file.path) ?? (omitMdExtension === true ? file.path.replace(/\.md$/i, "") : file.path)),
      getFileCache: () => ({ headings: [] }),
    },
    vault: {
      ...events("vault"),
      getFiles: options.getFiles ?? (() => []),
      getFileByPath: (path: string) => options.lookupFiles?.find((file) => file.path === path) ?? null,
    },
  } as unknown as AppFixture;
}

function candidateFile(path: string, mtime: number) {
  return Object.assign(new TFile(path), { stat: { mtime } });
}
