// A secret selected in the editor can disappear before commit. Consult the available IDs at commit time and
// inspect the mapping saved to settings.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "A corrupt mapping is recoverable. Renaming preserves the selected secret. Linking validates the selection at commit time and saves only its ID. The order of stored mappings is immaterial.",
  authority: "Obsidian keychain mapping editor contract",
  limits:
    "Secret stays available or disappears during linking. Edit, cancel or unlink one of two mappings. A pending edit excludes conflicting row actions. A missing entry needs an explicit replacement. With an empty keychain the user can cancel, add a secret, and retry.",
};

export function expectedHistory(scenario: string) {
  const saved = [
    { name: "OTHER", secretId: "stable" },
    { name: "TOKEN", secretId: "first" },
  ];
  if (scenario === "empty keychain then retry")
    return [
      { checkpoint: "cannot link without any secrets", value: { unavailable: true, explanation: true, editors: 1 } },
      { checkpoint: "cancel returns to mappings", value: { editors: 0, saved: [] } },
      { checkpoint: "retry with a new secret", value: { ready: true, saved: [{ name: "NEW", secretId: "second" }], editing: false } },
    ];
  const renamed = (secretId: string) => [saved[0], { name: "RENAMED", secretId }];
  if (scenario === "another row during an edit")
    return [
      { checkpoint: "still editing only the original name", value: ["RENAMED"] },
      { checkpoint: "uncommitted mappings", value: saved },
      { checkpoint: "confirmed across other row actions", value: renamed("first") },
    ];
  if (scenario === "rename preserving secret") return [{ checkpoint: "rename without reselecting a secret", value: renamed("first") }];
  if (scenario === "replace a missing saved secret")
    return [
      { checkpoint: "rename without reselecting a secret", value: saved },
      { checkpoint: "can choose a replacement", value: true },
      { checkpoint: "rename after explicit selection", value: renamed("second") },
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
    "rename preserving secret",
    "replace a missing saved secret",
    "empty keychain then retry",
    "another row during an edit",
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
