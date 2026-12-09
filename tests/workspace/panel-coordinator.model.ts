// Three operations can use the same leaves: repair chooses a persistent owner, restore reopens saved
// conversations, and activation decides whether the original panel should receive focus. Only repair
// admits several valid answers.
import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../support/event-orders";
import type { OracleDefinition } from "../support/oracle-definition";

type Repair = { order: readonly ("first" | "second" | "select second" | "repair")[] };
function survivors(history: Repair) {
  const eligible = history.order.slice(0, history.order.indexOf("repair"));
  const owners = eligible.includes("select second") ? ["second"] : eligible.length === 1 ? eligible : ["first", "second"];
  return owners.map((owner) => [
    { checkpoint: "owners", value: [owner] },
    { checkpoint: "repair again", value: [owner] },
  ]);
}
export const repair = {
  id: "workspace.repair-convergence",
  law: {
    statement:
      "Repairing duplicate persistent panels leaves one owner and keeps it on the next repair. A materialized panel takes precedence over a deferred one; between attached panels the active one remains.",
    authority: "docs/design.md — independent working surfaces and the existing workspace repair contract.",
    limits:
      "Two leaves for one thread; all six materialization/repair orders and an explicit active selection. Broader rankings and ties belong to workspace.persistent-owner.",
  },
  histories: [...eventOrders("first", "second", "repair"), { order: ["first", "second", "select second", "repair"] }] satisfies Repair[],
  model: survivors,
  check: (_, trace, alternatives) =>
    differs(
      "valid history",
      "owner",
      alternatives.some((expected) => !differs("trace", "owner", trace, expected)),
      true,
    ) ?? pass,
  calibrations: [
    {
      name: "second repair changes ownership",
      law: "owner",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "repair again") return entry;
          const first = trace[0]?.value;
          return { ...entry, value: [Array.isArray(first) && first[0] === "first" ? "second" : "first"] };
        }),
    },
  ],
} satisfies OracleDefinition<Repair, ReturnType<typeof survivors>>;

type Restore = "open" | "closed" | "replace saved layout";
export const restore = {
  id: "workspace.saved-layout",
  law: {
    statement:
      "Restoring a saved layout displays the saved conversation or empty slot. In a live workspace one unavailable panel remains retryable without preventing use of an available panel; a closed workspace does not reopen it.",
    authority: "docs/design.md — independent working surfaces and retirement of a workspace.",
    limits:
      "Two independent saved conversations, one refused load followed by a retry, or replacement by an empty saved slot. Host timing is controlled.",
  },
  histories: ["open", "closed", "replace saved layout"] satisfies Restore[],
  model: (history: Restore) => {
    if (history === "replace saved layout")
      return [
        { checkpoint: "saved conversation", value: { title: "Codex: Saved research", thread: "research" } },
        { checkpoint: "empty saved slot", value: { title: "Codex", thread: null } },
      ];
    if (history === "closed") return [{ checkpoint: "restored panels", value: [] }];
    return [
      { checkpoint: "use available panel before retry", value: { open: ["second"], sent: ["second"] } },
      { checkpoint: "restored panels", value: ["first", "second"] },
      { checkpoint: "use recovered panel", value: ["second", "first"] },
    ];
  },
  check: (_, trace, expected) => differs("layout", "restore", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a failed panel delays the available conversation",
      law: "restore",
      history: { enumerated: 0 },
      corrupt: (trace) => [{ checkpoint: "use available panel before retry", value: { open: [], sent: [] } }, ...trace.slice(1)],
    },
  ],
} satisfies OracleDefinition<Restore>;

type Open =
  | { kind: "focus"; order: readonly ("activate" | "reveal" | "replace")[] }
  | { kind: "typing elsewhere" }
  | { kind: "dismiss during open"; anotherPanel: boolean };
export const open = {
  id: "workspace.open-intent",
  law: {
    statement:
      "Opening a thread gives focus to the originally requested panel after activation and reveal. An obsolete open must not focus a replacement, steal focus from the panel where the user started typing, or create a panel after dismissal.",
    authority: "docs/design.md — each panel is an independent working surface.",
    limits:
      "All six orders of activation, reveal and replacement, typing in a second panel during a resume, and dismissing the only or one of two panels.",
  },
  histories: [
    ...eventOrders("activate", "reveal", "replace").map(({ order }) => ({ kind: "focus" as const, order })),
    { kind: "typing elsewhere" },
    { kind: "dismiss during open", anotherPanel: false },
    { kind: "dismiss during open", anotherPanel: true },
  ] satisfies Open[],
  model: (history: Open) => {
    if (history.kind === "typing elsewhere") return [{ checkpoint: "after loading", value: { opened: "first", typingInSecond: true } }];
    if (history.kind === "dismiss during open")
      return [{ checkpoint: "remaining chat panels", value: history.anotherPanel ? ["other"] : [] }];
    return [{ checkpoint: "focused panels", value: history.order.at(-1) === "replace" ? ["original"] : [] }];
  },
  check: (_, trace, expected) => differs("focus", "open", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a replaced panel receives focus",
      law: "open",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "focused panels", value: ["replacement"] }],
    },
  ],
} satisfies OracleDefinition<Open>;
