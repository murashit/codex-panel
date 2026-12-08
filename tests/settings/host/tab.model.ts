// A secret selected in the editor can disappear before commit. Consult the available IDs at commit time and
// inspect the mapping saved to settings.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement: "A corrupt mapping is recoverable. Linking validates the selected secret again at commit time and saves only its ID.",
  authority: "Obsidian keychain mapping editor contract",
  limits: "Secret stays available or disappears during linking. Cancel, unlink, or a locked keychain while editing one of two mappings.",
};

export function expectedHistory(scenario: string) {
  const saved = [
    { name: "TOKEN", secretId: "first" },
    { name: "OTHER", secretId: "stable" },
  ];
  if (scenario === "cancel then unlink")
    return [
      { checkpoint: "cancel retained mappings", value: saved },
      { checkpoint: "unlink retained other mapping", value: [{ name: "OTHER", secretId: "stable" }] },
    ];
  if (scenario === "name collision then retry")
    return [
      { checkpoint: "duplicate name", value: { reported: true, mappings: saved } },
      {
        checkpoint: "corrected name",
        value: [
          { name: "NEW_TOKEN", secretId: "second" },
          { name: "OTHER", secretId: "stable" },
        ],
      },
    ];
  if (scenario === "keychain unavailable") return [{ checkpoint: "verification failed", value: { reported: true, mappings: saved } }];
  if (scenario === "existing mapping")
    return [
      {
        checkpoint: "edited mappings",
        value: [
          { name: "OTHER", secretId: "stable" },
          { name: "TOKEN", secretId: "second" },
        ],
      },
    ];
  const removed = scenario === "removed";
  const first = [{ name: "TOKEN", secretId: "first" }];
  return [
    { checkpoint: "reset", value: [] },
    { checkpoint: "incomplete link", value: true },
    { checkpoint: "complete link", value: true },
    { checkpoint: "first save", value: removed ? [] : first },
    ...(removed ? [{ checkpoint: "failure shown", value: true }] : []),
    { checkpoint: "saved", value: removed ? [{ name: "TOKEN", secretId: "second" }] : first },
  ];
}

export const definition = {
  id: "settings.secret-edit",
  law,
  histories: [
    "removed",
    "available",
    "choose secret before naming",
    "existing mapping",
    "cancel then unlink",
    "keychain unavailable",
    "name collision then retry",
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "settings.secret-edit", trace, expected) ?? pass,
  calibrations: [
    {
      name: "deleted keychain ID persisted",
      law: "settings.secret-edit",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "first save" ? { ...v, value: [{ name: "TOKEN", secretId: "first" }] } : v)),
    },
  ],
} satisfies OracleDefinition<string>;
