import { type App, FileSystemAdapter } from "obsidian";
import { describe, expect, it } from "vitest";

import { getVaultPath } from "../src/plugin-vault.obsidian";

describe("plugin vault", () => {
  it.each([{}, new FileSystemAdapter()])("rejects a vault without a desktop filesystem path", (adapter) => {
    expect(() => getVaultPath({ vault: { adapter } } as unknown as App)).toThrow(
      "This plugin requires a desktop vault with a local basePath.",
    );
  });
});
