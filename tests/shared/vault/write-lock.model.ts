import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedWrites({ fails }: { keyKind: string; fails: boolean }) {
  return [
    { checkpoint: "independent", value: ["independent", []] },
    { checkpoint: "settled", value: [fails ? "failed" : "first", "next", ["next"]] },
  ];
}

export const definition = {
  id: "vault.write-lock",
  law: {
    statement: "A pending write excludes its vault only. Success or failure releases the next writer.",
    authority: "Vault write lock public contract",
    limits: "Two vaults and two writes to the first; implicit and shared explicit keys.",
  },
  histories: ["explicit", "implicit"].flatMap((keyKind) => [true, false].map((fails) => ({ keyKind, fails }))),
  model: expectedWrites,
  check: (_, trace, expected) => differs("vault", "lock", trace, expected) ?? pass,
  calibrations: [
    {
      name: "queued writer starts early",
      law: "lock",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "independent", value: ["independent", ["next"]] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedWrites>[0]>;
