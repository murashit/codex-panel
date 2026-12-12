import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement: "A pending write excludes its vault only. Queued writers get a turn in order after either success or failure.",
  authority:
    "Queue three [writes to vault A](https://github.com/murashit/codex-panel/commit/d36d180d0996135f36361d4074e7af80d150eac5) and one to B. B can finish while A waits. The test expects the two waiting writers in A to proceed in order even if the first write fails.",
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
