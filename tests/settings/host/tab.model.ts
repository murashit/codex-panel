import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory(removed: boolean) {
  const first = [{ name: "TOKEN", secretId: "first" }];
  return [
    { checkpoint: "reset control", value: "Reset mappings" },
    { checkpoint: "reset", value: [] },
    { checkpoint: "first save", value: [removed ? [] : first, removed] },
    { checkpoint: "saved", value: removed ? [{ name: "TOKEN", secretId: "second" }] : first },
  ];
}

export const definition = {
  id: "settings.secret-edit",
  law: {
    statement: "A corrupt mapping is recoverable. Linking validates the selected secret again at commit time and saves only its ID.",
    authority: "Obsidian keychain mapping editor contract",
    limits: "Secret stays available or disappears and is replaced while the editor is open.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "settings.secret-edit", trace, expected) ?? pass,
  calibrations: [
    {
      name: "deleted keychain ID persisted",
      law: "settings.secret-edit",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "first save" ? { ...v, value: [[{ name: "TOKEN", secretId: "first" }], false] } : v)),
    },
  ],
} satisfies OracleDefinition<boolean>;
