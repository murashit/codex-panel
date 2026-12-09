// Hold one vault write pending and start another writer. A different vault can proceed, while the waiting
// writer may proceed after either settlement.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement: "A pending write excludes its vault only. Queued writers get a turn in order after either success or failure.",
  authority: "Vault write lock public contract",
  limits:
    "Two vaults and three writes to the first; implicit and shared explicit keys. This observes concurrent access and handoff, not memory collection.",
};

type History = { keyKind: string; fails: boolean };
export function expectedWrites(history: History) {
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
