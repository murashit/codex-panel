// Hold one vault write pending and start another writer. A different vault can proceed, while the waiting
// writer may proceed after either settlement.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "A pending write excludes its vault only. Success or failure releases the next writer. Repeatedly opening, writing to and closing vaults does not keep growing the collection of retained vaults.",
  authority: "Vault write lock public contract",
  limits:
    "Two vaults and three writes to the first; implicit and shared explicit keys. Six batches of eight retired vaults mix successful and refused writes. The final batch can retain as many vaults as the previous batch. Growth beyond this finite sample is unobserved.",
};

type History = { keyKind: string; fails: boolean } | "discard completed destinations";
export function expectedWrites(history: History) {
  if (typeof history === "string") return [{ checkpoint: "retention stabilizes", value: true }];
  const { fails } = history;
  return [
    { checkpoint: "independent", value: ["independent", []] },
    { checkpoint: "second writing", value: ["next"] },
    { checkpoint: "settled", value: [fails ? "failed" : "first", "next", "third", ["next", "third"]] },
  ];
}

export const definition = {
  id: "vault.write-lock",
  law,
  histories: [
    ...["explicit", "implicit"].flatMap((keyKind) => [true, false].map((fails) => ({ keyKind, fails }))),
    "discard completed destinations",
  ] as History[],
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
