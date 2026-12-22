import { setImmediate as nextTask } from "node:timers/promises";
import { queryObjects } from "node:v8";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { uniqueVaultPath, type VaultPathDestination, withVaultWriteLock } from "../../../src/shared/vault/write-operations";

describe("vault write locks", () => {
  it("does not keep accumulating retired vaults across equal batches of successful and refused writes", async () => {
    class RetiredVault {
      destination(): VaultPathDestination {
        return {
          writeLockKey: this,
          normalizePath: (path) => path,
          exists: async () => false,
          createFolder: async () => undefined,
        };
      }
    }
    async function finishBatch() {
      for (let i = 0; i < 8; i++) {
        await withVaultWriteLock(new RetiredVault().destination(), async () => {
          if (i % 2) throw new Error("write refused");
        }).catch((error: unknown) => {
          if (!(error instanceof Error) || error.message !== "write refused") throw error;
        });
      }
      await nextTask();
    }

    for (let batch = 0; batch < 5; batch++) await finishBatch();
    const afterFiveBatches = queryObjects(RetiredVault, { format: "count" });
    await finishBatch();
    const afterSixBatches = queryObjects(RetiredVault, { format: "count" });
    expect(afterSixBatches).toBeLessThanOrEqual(afterFiveBatches);
  });
});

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
