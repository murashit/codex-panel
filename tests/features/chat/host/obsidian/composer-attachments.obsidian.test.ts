// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import { createVaultComposerAttachmentHandler } from "../../../../../src/features/chat/host/obsidian/composer-attachments.obsidian";

describe("vault composer attachments", () => {
  it("returns committed attachments when a later file fails and continues saving the remaining files", async () => {
    const vault = vaultFixture();
    const handler = createVaultComposerAttachmentHandler({ app: { vault } as never, attachmentFolder: () => "Files" });
    const failed = new File(["unreadable"], "broken.txt");
    vi.spyOn(failed, "arrayBuffer").mockRejectedValue(new Error("File read failed"));
    const result = await handler.saveFiles([new File(["first"], "first.txt"), failed, new File(["last"], "last.txt")]);
    expect(result).toEqual({
      attachments: [
        { kind: "file", name: "first", path: "Files/first.txt", marker: "[[Files/first.txt]]" },
        { kind: "file", name: "last", path: "Files/last.txt", marker: "[[Files/last.txt]]" },
      ],
      failures: [{ name: "broken.txt", message: "File read failed" }],
    });
    expect(vault.createBinary.mock.calls.map(([path]) => path)).toEqual(["Files/first.txt", "Files/last.txt"]);
  });

  it("rejects relative attachment folder segments before sanitizing", async () => {
    const handler = createVaultComposerAttachmentHandler({
      app: { vault: vaultFixture() } as never,
      attachmentFolder: () => "../Files",
    });

    await expect(handler.saveFiles([new File(["pdf"], "Paper.pdf", { type: "application/pdf" })])).rejects.toThrow(
      "Attachment folder cannot contain relative path segments.",
    );
  });
});

function vaultFixture() {
  return {
    getAbstractFileByPath: () => null,
    createFolder: async () => {},
    createBinary: vi.fn(async (_path: string, _data: ArrayBuffer) => {}),
  };
}
