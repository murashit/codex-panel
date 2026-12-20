import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const controls = ["rename", "auto-name", "pin", "archive"] as const;
const actions = [...controls, "/rename", "/archive"] as const;
const histories = [
  ...actions.flatMap((action) =>
    (["other", "current"] as const).flatMap((target) =>
      (["stay", "switch", "return"] as const).map((navigation) => ({ action, target, navigation })),
    ),
  ),
  ...controls.map((action) => ({ action, target: "Threads" as const, navigation: "stay" as const })),
];

type History = (typeof histories)[number];
const id = "threads.failure-feedback";
export const definition = {
  id: "threads.failure-feedback",
  law: {
    statement:
      "A failed rename, title suggestion, pin or archive from a thread control produces one notice and no chat message. A failed /rename or /archive produces one message in the initiating chat and no notice. Switching conversations before a panel action fails suppresses that failure, even after switching back.",
    authority:
      "[Thread management feedback](https://github.com/murashit/codex-panel/pull/459). While reading A, renaming B from the list must leave A’s conversation alone. Asking for the same rename with /rename in A deserves a reply there.",
    limits:
      "One delayed failure at a time. The panel acts on the current or another thread. The standalone Threads view stays open. Successful exports, unrelated notifications and other commands are outside this law.",
  },
  histories,
  model: ({ action, navigation }: History) => [
    {
      checkpoint: "failure delivered",
      value: navigation !== "stay" ? { chat: 0, notices: 0 } : action.startsWith("/") ? { chat: 1, notices: 0 } : { chat: 0, notices: 1 },
    },
  ],
  check: (_, trace, expected) => differs("trace", id, trace, expected) ?? pass,
  calibrations: [
    {
      name: "a row failure also appears in chat",
      law: id,
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "failure delivered", value: { chat: 1, notices: 1 } }],
    },
    {
      name: "a command failure disappears",
      law: id,
      history: { enumerated: 24 },
      corrupt: () => [{ checkpoint: "failure delivered", value: { chat: 0, notices: 0 } }],
    },
    {
      name: "returning revives a stale failure",
      law: id,
      history: { enumerated: 2 },
      corrupt: () => [{ checkpoint: "failure delivered", value: { chat: 0, notices: 1 } }],
    },
  ],
} satisfies OracleDefinition<History>;
