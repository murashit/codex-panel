import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isVaultConfigPath, pathRelativeToRoot, vaultRelativePath } from "../../../src/domain/files/paths";
import { parseFileHref } from "../../../src/domain/files/vault-links";

describe("file path helpers", () => {
  it("keeps nested paths inside POSIX and Windows vaults and rejects traversal beyond them", () => {
    const segment = fc.string({ unit: fc.constantFrom("a", "B", "0", "-", "_"), minLength: 1, maxLength: 8 });
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 6 }), fc.boolean(), (segments, windows) => {
        const separator = windows ? "\\" : "/";
        const root = windows ? "C:\\Vault" : "/Vault";
        const nested = [root, ...segments].join(separator);
        const file = `${nested}${separator}note.md`;
        const escapingFile = `${nested}${separator}${(`..${separator}`).repeat(segments.length + 1)}outside.md`;
        const siblingFile = `${root}-other${separator}note.md`;

        expect(vaultRelativePath(root, file)).toBe(`${segments.join("/")}/note.md`);
        expect(vaultRelativePath(root, escapingFile)).toBeNull();
        expect(vaultRelativePath(root, siblingFile)).toBeNull();
        expect(vaultRelativePath(nested, [root, ...segments.slice(0, -1)].join(separator))).toBeNull();
      }),
    );
  });

  it("decodes note names and headings without treating encoded delimiters as locations", () => {
    const text = fc.string({ unit: fc.constantFrom("a", " ", "%", "#", ":", "+", "&", "2", "界", "😀"), minLength: 1 });
    fc.assert(
      fc.property(text, fc.option(text, { nil: null }), fc.constantFrom("", ":12", ":12:45"), (name, heading, location) => {
        const href = `docs/${encodeURIComponent(name)}${location}${heading === null ? "" : `#${encodeURIComponent(heading)}`}`;
        expect(parseFileHref(href)).toEqual({ path: `docs/${name}`, subpath: heading === null ? "" : `#${heading}` });
      }),
      {
        examples: [
          ["Note:123", null, ""],
          ["A#B %.md", "Costs: 20% + R&D", ":12:45"],
        ],
      },
    );
  });

  it("preserves literal percent signs in unescaped file names", () => {
    expect(parseFileHref("docs/100%.md")).toEqual({ path: "docs/100%.md", subpath: "" });
  });

  it("keeps external hrefs out of file path handling", () => {
    expect(parseFileHref("https://example.com/docs/Guide.md")).toBeNull();
    expect(parseFileHref("file:///outside/Note.md")).toBeNull();
    expect(parseFileHref("//example.com/docs/Guide.md")).toBeNull();
    expect(parseFileHref("C:/Vault/docs/Guide.md")).toEqual({ path: "C:/Vault/docs/Guide.md", subpath: "" });
    expect(parseFileHref("\\\\server\\share\\Vault\\Guide.md")).toEqual({
      path: "\\\\server\\share\\Vault\\Guide.md",
      subpath: "",
    });
  });

  it("resolves vault-relative paths only when the caller allows relative inputs", () => {
    expect(vaultRelativePath("/Vault", "docs/Guide.md")).toBeNull();
    expect(vaultRelativePath("/Vault", "docs/Guide.md", { allowRelative: true })).toBe("docs/Guide.md");
    expect(vaultRelativePath("/Vault", "/Vault/docs/../Guide.md")).toBe("Guide.md");
    expect(vaultRelativePath("/Vault", "../outside.md", { allowRelative: true })).toBeNull();
    expect(vaultRelativePath("/Vault", "..", { allowRelative: true })).toBeNull();
    expect(vaultRelativePath("C:\\Vault", "C:outside.md", { allowRelative: true })).toBeNull();
    expect(vaultRelativePath("\\\\server\\share\\Vault", "\\\\server\\share\\Vault\\Notes\\Guide.md")).toBe("Notes/Guide.md");
  });

  it("labels paths relative to a root without hiding sibling absolute paths", () => {
    expect(pathRelativeToRoot("C:\\Vault\\project\\src\\main.ts", "C:\\Vault\\project")).toBe("src/main.ts");
    expect(pathRelativeToRoot("C:\\Vault\\project-other\\src\\main.ts", "C:\\Vault\\project")).toBe("C:/Vault/project-other/src/main.ts");
    expect(pathRelativeToRoot("/Vault/project/docs/../src/main.ts", "/Vault/project")).toBe("src/main.ts");
    expect(pathRelativeToRoot("C:\\Vault\\project\\src\\main.ts")).toBe("C:/Vault/project/src/main.ts");
  });

  it("canonicalizes paths before enforcing the configured Obsidian directory boundary", () => {
    expect(isVaultConfigPath("docs/../.obsidian/plugins/example/main.js", ".obsidian")).toBe(true);
    expect(isVaultConfigPath(".obsidian/plugins/example/main.js", ".obsidian/")).toBe(true);
    expect(isVaultConfigPath(".obsidian/../notes/example.md", ".obsidian")).toBe(false);
    expect(isVaultConfigPath(".OBSIDIAN/plugins/example/main.js", ".obsidian", "C:\\Vault")).toBe(true);
    expect(isVaultConfigPath("", "")).toBe(false);
  });
});
