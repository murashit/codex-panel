import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../../support/event-orders";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "Each replacement releases its own queued facts; independent publications may finish in either order. A refresh shows the source until its child is published, then selects the child. Previously identified conversations remain available during a fork, and an archive refresh must not announce the source as archived before its replacement is published. A list containing neither must not highlight another row.",
  authority:
    "[Which state wins](design.md#which-state-wins). During replacement the source is still a valid choice until the child is published. An empty page cannot justify selecting an unrelated row.",
  limits: "Two concurrent replacements, or one replacement while its source is refreshed, renamed or restored.",
};

export function expectedHistory({ order }: { order: readonly string[] }) {
  if (order[0] === "rename during publication")
    return [
      { checkpoint: "first fork announced", value: ["a renamed", null] },
      { checkpoint: "second fork announced", value: { names: ["a renamed", "b renamed"], sourceRetained: true } },
    ];
  if (order[0] === "unknown row during refresh")
    return [
      {
        checkpoint: "before fork outcome",
        value: order[1] === "retry archive" ? { rows: ["other", "source"], refresh: "ready" } : { rows: ["source"], refresh: "waiting" },
      },
      { checkpoint: "fork settled", value: { rows: order[1] === "retry archive" ? ["other"] : ["other", "source"], refresh: "ready" } },
    ];
  if (order[0] === "independent row during fork")
    return [
      { checkpoint: "while the fork is outstanding", value: order[1] === "restored" ? ["returning", "source"] : ["filed", "returning"] },
    ];
  if (order[0] === "archive listing precedes publication")
    return [
      { checkpoint: "before archive confirmation", value: { active: ["source"], archived: ["previous"] } },
      { checkpoint: "after archive confirmation", value: { active: ["child"], archived: ["previous", "source"] } },
    ];
  if (order[0] === "finish after source update")
    return [
      {
        checkpoint: "published lists",
        value:
          order[1] === "restore"
            ? { active: ["child", "source"], archived: [] }
            : { active: ["child"], archived: [{ id: "source", name: "Renamed source" }] },
      },
    ];
  if (order[0] === "refresh")
    return [
      { checkpoint: "child not identified", value: ["source"] },
      { checkpoint: "child identified", value: { visible: ["source"], selected: "source" } },
      { checkpoint: "both rows outside refreshed page", value: ["source"] },
      { checkpoint: "filtered list without source", value: null },
      {
        checkpoint: "publication finished",
        value: { visible: order[1] === "archive" ? ["child"] : ["child", "source"], selected: "child" },
      },
    ];
  const done = new Set<string>();
  return order.map((event) => {
    done.add(event);
    return { checkpoint: event, value: ["a", "b"].filter((id) => done.has("rename-both") && done.has(`finish-${id}`)) };
  });
}

export const definition = {
  id: "catalog.replace",
  law,
  histories: [
    ...eventOrders("finish-a", "finish-b", "rename-both"),
    { order: ["rename during publication"] },
    { order: ["refresh", "archive"] },
    { order: ["refresh", "keep source"] },
    { order: ["finish after source update", "restore"] },
    { order: ["finish after source update", "rename"] },
    { order: ["unknown row during refresh", "failed fork"] },
    { order: ["unknown row during refresh", "retry archive"] },
    { order: ["archive listing precedes publication"] },
    { order: ["independent row during fork", "restored"] },
    { order: ["independent row during fork", "filed"] },
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("published", "replacement", trace, expected) ?? pass,
  calibrations: [
    {
      name: "rename emitted twice",
      law: "replacement",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((item, index) => (index === t.length - 1 ? { ...item, value: ["a", "a", "b"] } : item)),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
