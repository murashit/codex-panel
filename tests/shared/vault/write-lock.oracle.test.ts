import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { type VaultPathDestination, withVaultWriteLock } from "../../../src/shared/vault/write-operations";
import { deferred } from "../../support/async";
import { expectedWrites } from "./write-lock.model";

oracleProperty({
  id: "vault.write-lock",
  owns: ["src/shared/vault/write-operations.ts", "src/shared/async/keyed-operation-coordinator.ts"],
  law: {
    statement: "A pending write excludes its vault only. Success or failure releases the next writer.",
    authority: "Vault write lock public contract",
    limits: "Two vaults and two writes to the first; implicit and shared explicit keys.",
  },
  histories: ["explicit", "implicit"].flatMap((keyKind) => [true, false].map((fails) => ({ keyKind, fails }))),
  model: expectedWrites,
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
  check: (_, trace, expected) => differs("vault", "lock", trace, expected) ?? pass,
  calibrations: [
    {
      name: "queued writer starts early",
      law: "lock",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "independent", value: ["independent", ["next"]] }, ...t.slice(1)],
    },
  ],
});
