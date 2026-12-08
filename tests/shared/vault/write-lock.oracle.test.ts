import { queryObjects } from "node:v8";
import { oracleProperty } from "@tanstack/oracles";
import { type VaultPathDestination, withVaultWriteLock } from "../../../src/shared/vault/write-operations";
import { deferred } from "../../support/async";
import { definition } from "./write-lock.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/shared/vault/write-operations.ts#withVaultWriteLock", "src/shared/async/keyed-operation-coordinator.ts"],
  async driver(history, observe) {
    if (history === "discard completed destinations") {
      // Use a fresh class per history so only this invocation's vaults can be counted.
      class RetiredVault {}
      async function finishWrites() {
        for (let i = 0; i < 8; i++) {
          await withVaultWriteLock(
            {
              writeLockKey: new RetiredVault(),
              normalizePath: (path) => path,
              exists: async () => false,
              createFolder: async () => undefined,
            },
            async () => {
              if (i % 2) throw new Error("write refused");
            },
          ).catch((error: unknown) => {
            if (!(error instanceof Error) || error.message !== "write refused") throw error;
          });
        }
      }
      let previousCount = 0;
      let count = 0;
      for (let batch = 0; batch < 6; batch++) {
        await finishWrites();
        await new Promise<void>((resolve) => setImmediate(resolve));
        previousCount = count;
        count = queryObjects(RetiredVault, { format: "count" });
      }
      observe("retention stabilizes", count <= previousCount);
      return;
    }
    const { keyKind, fails } = history;
    const destination = (): VaultPathDestination => ({
      ...(keyKind === "explicit" ? { writeLockKey: {} } : {}),
      normalizePath: (path) => path,
      exists: async () => false,
      createFolder: async () => undefined,
    });
    const vault = destination();
    const sameVault = keyKind === "explicit" ? { ...vault } : vault;
    const release = deferred<void>();

    const calls: string[] = [];
    async function write(target: VaultPathDestination, operation: () => Promise<string>) {
      try {
        return await withVaultWriteLock(target, operation);
      } catch (error) {
        return error instanceof Error ? error.message : "write rejected";
      }
    }
    const first = write(vault, async () => {
      await release.promise;
      if (fails) throw new Error("failed");
      return "first";
    });
    const releaseNext = deferred<void>();
    const next = write(sameVault, async () => {
      calls.push("next");
      await releaseNext.promise;
      return "next";
    });
    const other = await write(destination(), async () => "independent");
    observe("independent", [other, [...calls]]);
    release.resolve();
    const firstResult = await first;
    const third = write(sameVault, async () => {
      calls.push("third");
      return "third";
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    observe("second writing", [...calls]);
    releaseNext.resolve();
    observe("settled", [firstResult, await next, await third, [...calls]]);
  },
});
