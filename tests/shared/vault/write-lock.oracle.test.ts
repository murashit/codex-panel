/**
 * Writes queue in order within one vault. Failure releases the next writer, and another vault can proceed
 * independently.
 *
 * ```ts
 * withVaultWriteLock(destination, write) // → waits for the preceding write in the same vault
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { type VaultPathDestination, withVaultWriteLock } from "../../../src/shared/vault/write-operations";
import { deferred } from "../../support/async";
import { definition } from "./write-lock.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/shared/vault/write-operations.ts#withVaultWriteLock", "src/shared/async/keyed-operation-coordinator.ts"],
  async driver(history, observe) {
    const { keyKind, fails } = history;
    const destination = (): VaultPathDestination => ({
      ...(keyKind === "explicit" ? { writeLockKey: {} } : {}),
      normalizePath: (path) => path,
      exists: async () => false,
      createFolder: async () => undefined,
    });
    const vault = destination();
    const sameVault = keyKind === "explicit" ? { ...vault } : vault;
    const release = deferred();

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
    const releaseNext = deferred();
    const next = write(sameVault, async () => {
      calls.push("next");
      await releaseNext.promise;
      return "next";
    });
    const third = write(sameVault, async () => {
      calls.push("third");
      return "third";
    });
    const other = await write(destination(), async () => "independent");
    observe("independent", [other, [...calls]]);
    release.resolve();
    const firstResult = await first;
    await nextTask();
    observe("second writing", [...calls]);
    releaseNext.resolve();
    observe("settled", [firstResult, await next, await third, [...calls]]);
  },
});
