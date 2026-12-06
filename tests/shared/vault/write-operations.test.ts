import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { uniqueVaultPath, type VaultPathDestination } from "../../../src/shared/vault/write-operations";

describe("vault write paths", () => {
  it.each([
    [`a.${"界".repeat(84)}`, `a 2.${"界".repeat(83)}`],
    [`${"界".repeat(84)}.md`, `${"界".repeat(83)} 2.md`],
  ])("fits both the collision number and extension within the byte budget", async (filename, numbered) => {
    const result = await uniqueVaultPath(memoryDestination([`Files/${filename}`]), "Files", filename);
    expect(result).toBe(`Files/${numbered}`);
  });

  it.each([
    ["Paper", ".pdf"],
    ["README", ""],
    [".env", ""],
    ["Paper.v1", ".pdf"],
    [".env", ".local"],
  ])("finds the first unused collision path for %s%s", async (stem, extension) => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { maxLength: 8 }), async (occupied) => {
        const filename = `${stem}${extension}`;
        const candidates = [
          `Files/${filename}`,
          ...Array.from({ length: occupied.length }, (_, index) => `Files/${stem} ${String(index + 2)}${extension}`),
        ];
        const destination = memoryDestination(candidates.filter((_, index) => occupied[index]));
        const expected = candidates.find((_, index) => !occupied[index]);

        await expect(uniqueVaultPath(destination, "Files", filename)).resolves.toBe(expected);
      }),
      { examples: [[[true, true]], [[true, false, true]], [[false, true]]] },
    );
  });
});

function memoryDestination(existingPaths: readonly string[]): Pick<VaultPathDestination, "normalizePath" | "exists"> {
  const paths = new Set(existingPaths);
  return {
    normalizePath: (path) => path.replace(/[\\/]+/g, "/").replace(/^\/+|\/+$/g, ""),
    exists: async (path) => paths.has(path),
  };
}
