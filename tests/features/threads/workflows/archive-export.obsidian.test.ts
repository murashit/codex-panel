import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Vault } from "obsidian";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ThreadTranscript } from "../../../../src/domain/threads/transcript";
import { exportArchivedThreadMarkdown } from "../../../../src/features/threads/workflows/archive-export";
import { createObsidianVaultMarkdownDestination } from "../../../../src/shared/vault/write-destination.obsidian";
import { deferred, expectPending } from "../../../support/async";
import { panelThreadFixture } from "../../../support/panel-thread";

describe("archive export workflow", () => {
  it("saves concurrent exports to distinct notes in a normalized literal folder", async () => {
    const writing = deferred<void>();
    const release = deferred<void>();
    const { vault, root } = await fileVault(async () => {
      writing.resolve();
      await release.promise;
    });
    await mkdir(join(root, "Codex Archives"));
    const settings = {
      archiveExportFolderTemplate: "Codex\u00a0Archives//Cafe\u0301/{{date}}",
      archiveExportFilenameTemplate: "{{title}} {{shortId}}",
      archiveExportTags: "codex, archive",
    };
    const save = (text: string) =>
      exportArchivedThreadMarkdown(
        thread({
          id: "abcdef12-9999",
          name: "My/Cafe\u0301?",
          transcriptEntries: [{ kind: "user", text, timestamp: null }],
        }),
        settings,
        createObsidianVaultMarkdownDestination(vault),
      );

    const first = save("First transcript");
    await writing.promise;
    const second = save("Second transcript");
    await Promise.all([expectPending(first), expectPending(second)]);
    release.resolve();
    const paths = (await Promise.all([first, second])).map(({ path }) => path);
    const folder = "Codex Archives/Café/{{date}}";
    expect(paths).toEqual([`${folder}/My-Café- abcdef12.md`, `${folder}/My-Café- abcdef12 2.md`]);
    const [firstNote, secondNote] = await Promise.all(paths.map((path) => readFile(join(root, path), "utf8")));
    expect(firstNote).toContain('thread_id: "abcdef12-9999"');
    expect(firstNote).toContain('tags: ["codex", "archive"]');
    expect(firstNote).toContain("First transcript");
    expect(secondNote).toContain("Second transcript");
  });

  it("expands the full thread ID and local date and time into one sanitized Markdown filename", async () => {
    const { vault } = await fileVault();
    const result = await exportArchivedThreadMarkdown(
      thread({ name: "Review" }),
      { archiveExportFolderTemplate: "Exports", archiveExportFilenameTemplate: "{{title}}/{{date}}-{{time}} {{id}}.MD" },
      createObsidianVaultMarkdownDestination(vault),
      new Date(2026, 0, 2, 3, 4, 5),
    );
    expect(result.path).toBe("Exports/Review-2026-01-02-030405 019e0182-cb70-7a72-ab48-8bc9d0b0d781.MD");
  });

  it.each([
    ["Exports", "   ", "empty filename"],
    ["Exports", ".", "empty filename"],
    ["Exports", "..", "empty filename"],
    ["../outside", "{{title}}.md", "relative path segments"],
  ])("rejects invalid paths from folder %j and filename %j", async (folder, filename, error) => {
    const { vault } = await fileVault();
    await expect(
      exportArchivedThreadMarkdown(
        thread(),
        { archiveExportFolderTemplate: folder, archiveExportFilenameTemplate: filename },
        createObsidianVaultMarkdownDestination(vault),
      ),
    ).rejects.toThrow(error);
  });
});

function thread(overrides: Partial<ThreadTranscript> = {}): ThreadTranscript {
  return {
    ...panelThreadFixture({ id: "019e0182-cb70-7a72-ab48-8bc9d0b0d781", preview: "Preview", name: "Thread" }),
    transcriptEntries: [{ kind: "user", text: "Hello", timestamp: 1 }],
    ...overrides,
  };
}

async function fileVault(beforeWrite?: () => Promise<void>) {
  const temp = await mkdtemp(join(tmpdir(), "codex-panel-archive-"));
  onTestFinished(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, "vault");
  await mkdir(root);
  // The Obsidian API boundary uses actual directory and exclusive file creation.
  const vault = {
    getAbstractFileByPath: (path: string) => (existsSync(join(root, path)) ? { path } : null),
    createFolder: (path: string) => mkdir(join(root, path)),
    async create(path: string, text: string) {
      await beforeWrite?.();
      await writeFile(join(root, path), text, { flag: "wx" });
      return { path };
    },
  } as unknown as Vault;
  return { vault, root };
}
