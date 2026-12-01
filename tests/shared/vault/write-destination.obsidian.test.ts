import type { Vault } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { createObsidianVaultMarkdownDestination } from "../../../src/shared/vault/write-destination.obsidian";

describe("createObsidianVaultMarkdownDestination", () => {
  it("uses normalized Vault paths for existence checks, folder creation, and file writes", async () => {
    const vault = {
      getAbstractFileByPath: (path: string) => (path === "Codex Archives/Café" ? { path } : null),
      createFolder: vi.fn(),
      create: vi.fn(),
    };
    const destination = createObsidianVaultMarkdownDestination(vault as unknown as Vault);

    await expect(destination.exists("//Codex\u00a0Archives//Cafe\u0301//")).resolves.toBe(true);
    await destination.createFolder("//Codex\u00a0Archives//New//");
    await destination.createMarkdownFile("//Codex\u00a0Archives//Cafe\u0301//Thread.md", "body");

    expect(vault.createFolder).toHaveBeenCalledWith("Codex Archives/New");
    expect(vault.create).toHaveBeenCalledWith("Codex Archives/Café/Thread.md", "body");
  });
});
