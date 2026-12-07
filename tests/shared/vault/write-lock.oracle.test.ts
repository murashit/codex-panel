import { oracleProperty } from "@tanstack/oracles";
import { type VaultPathDestination, withVaultWriteLock } from "../../../src/shared/vault/write-operations";
import { deferred } from "../../support/async";
import { definition } from "./write-lock.model";

oracleProperty({
  ...definition,
  owns: ["src/shared/vault/write-operations.ts", "src/shared/async/keyed-operation-coordinator.ts"],
  async driver({ keyKind, fails }, observe) {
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
    const first = withVaultWriteLock(vault, async () => {
      await release.promise;
      if (fails) throw new Error("failed");
      return "first";
    }).catch((e: Error) => e.message);
    const next = withVaultWriteLock(sameVault, async () => {
      calls.push("next");
      return "next";
    });
    const other = await withVaultWriteLock(destination(), async () => "independent");
    observe("independent", [other, [...calls]]);
    release.resolve();
    observe("settled", [await first, await next, [...calls]]);
  },
});
