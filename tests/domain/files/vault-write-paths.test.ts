import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sanitizeVaultFilename, sanitizeVaultPathSegment, vaultRelativeFolderPath } from "../../../src/domain/files/vault-write-paths";

describe("vault write paths", () => {
  const maxSegmentLength = 120;
  const maxSegmentBytes = 255;

  it("keeps arbitrary folder segments within configured length and reserved-character rules", () => {
    const reservedChars = new Set('<>:"/\\|?*[]#^');
    const segment = fc.oneof(
      fc.string({ unit: "binary", maxLength: 180 }),
      fc.string({
        unit: fc.constantFrom("a", ".", " ", "\t", "\n", "<", ">", ":", '"', "/", "\\", "|", "?", "*", "[", "]", "#", "^", "😀"),
        maxLength: 180,
      }),
      fc.string({ unit: fc.constantFrom("a", "😀", "\ud800", "\udc00"), maxLength: 180 }),
    );
    fc.assert(
      fc.property(segment, (value) => {
        const result = sanitizeVaultPathSegment(value);

        expect(sanitizeVaultPathSegment(result)).toBe(result);
        expect(result.length).toBeLessThanOrEqual(maxSegmentLength);
        expect(Buffer.byteLength(result)).toBeLessThanOrEqual(maxSegmentBytes);
        expect(result).toBe(result.trim());
        expect(Array.from(result).every((char) => char.charCodeAt(0) >= 32 && !reservedChars.has(char))).toBe(true);
        expect(result).not.toMatch(/^\.+$/u);
        expect(result).not.toMatch(/\s{2,}/u);
        expect(Buffer.from(result).toString()).toBe(result);
      }),
      {
        examples: [
          ["Topic/[draft]#section^block?"],
          ["a".repeat(maxSegmentLength + 1)],
          ["界".repeat(90)],
          ["....."],
          ["a \t b"],
          ["x\udc00"],
        ],
      },
    );
  });

  it("retains readable path text through sanitization and truncation", () => {
    expect(sanitizeVaultPathSegment("Topic/[draft]#section^block?")).toMatch(/Topic.*draft.*section.*block/u);
    expect(sanitizeVaultPathSegment(`${"a".repeat(maxSegmentLength - 1)} b`)).toBe("a".repeat(maxSegmentLength - 1));
    expect(sanitizeVaultPathSegment(".private")).toBe(".private");
    expect(sanitizeVaultPathSegment("界".repeat(maxSegmentLength))).toBe(
      "界".repeat(Math.floor(maxSegmentBytes / Buffer.byteLength("界"))),
    );
    expect(sanitizeVaultPathSegment(`${"a".repeat(maxSegmentLength - 1)}😀`)).toBe("a".repeat(maxSegmentLength - 1));
    expect(sanitizeVaultPathSegment(`${".".repeat(maxSegmentLength)}a`)).toBe("");
    expect(sanitizeVaultPathSegment(`a\ud800b\udc00`)).toBe("a-b-");
  });

  it.each([".png", ".元-資料"])("preserves the extension %s while fitting as many complete characters as possible", (extension) => {
    const stem = "潮".repeat(maxSegmentLength);
    const availableBytes = maxSegmentBytes - Buffer.byteLength(extension);
    const expectedStem = "潮".repeat(Math.floor(availableBytes / Buffer.byteLength("潮")));
    expect(sanitizeVaultFilename(stem + extension)).toBe(expectedStem + extension);
  });

  it.each(["/outside", String.raw`C:\outside`, String.raw`\\server\share`])("rejects absolute vault folder path %s", (path) => {
    expect(() => vaultRelativeFolderPath(path, folderPathOptions())).toThrow("absolute");
  });

  it("validates vault-relative folder traversal before sanitizing its segments", () => {
    expect(() => vaultRelativeFolderPath("../outside", folderPathOptions())).toThrow("relative");
    expect(() => vaultRelativeFolderPath(" nested / .. /outside", folderPathOptions())).toThrow("relative");
    expect(() => vaultRelativeFolderPath("  /outside", folderPathOptions())).toThrow("absolute");
  });

  it("uses and normalizes the configured fallback for empty or sanitized-empty folders", () => {
    const options = folderPathOptions("Fallback\\Notes");

    expect(vaultRelativeFolderPath("  ", options)).toBe("Fallback/Notes");
    expect(vaultRelativeFolderPath("...", options)).toBe("Fallback/Notes");
  });

  it("rejects an empty folder when no fallback is configured", () => {
    expect(() => vaultRelativeFolderPath("  ", folderPathOptions())).toThrow("empty");
  });

  it("normalizes whitespace and empty sanitized segments in a relative folder", () => {
    expect(vaultRelativeFolderPath(" Parent // ... / Child ", folderPathOptions())).toBe("Parent/Child");
    expect(vaultRelativeFolderPath("Notes/C:/outside", folderPathOptions())).toBe("Notes/C-/outside");
  });
});

function folderPathOptions(emptyFallback?: string) {
  return {
    normalizePath: (path: string) => path.replaceAll("\\", "/"),
    emptyPathMessage: "empty",
    absolutePathMessage: "absolute",
    relativeSegmentMessage: "relative",
    ...(emptyFallback === undefined ? {} : { emptyFallback }),
  };
}
