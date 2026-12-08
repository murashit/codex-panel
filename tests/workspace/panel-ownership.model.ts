// Group panels by persistent thread. Attachment and active status determine eligible survivors, including
// ties where either leaf is valid.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../support/oracle-definition";

const law = {
  statement:
    "Duplicate repair selects only panels that share a persistent thread. Prefer an attached owner, then the active leaf. Equally ranked leaves can keep either owner.",
  authority: "docs/design.md — independent working surfaces and existing workspace repair contract.",
  limits: "Layout of up to 30 panels, three persistent threads.",
};

interface Panel {
  threadId: string | null;
  attached: boolean;
}
export interface Layout {
  panels: Panel[];
  activeIndex: number;
}
export function eligibleOwners({ panels, activeIndex }: Layout) {
  const groups = new Map<string, number[]>();
  panels.forEach(({ threadId }, index) => {
    if (threadId !== null) groups.set(threadId, [...(groups.get(threadId) ?? []), index]);
  });
  const owners = panels.flatMap((panel, index) => (panel.threadId === null ? [[index]] : []));
  for (const group of groups.values()) {
    const attached = group.filter((index) => panels[index]?.attached);
    const candidates = attached.length ? attached : group;
    owners.push(candidates.includes(activeIndex) ? [activeIndex] : candidates);
  }
  return owners;
}

const panel = fc.record({ threadId: fc.option(fc.constantFrom("a", "b", "c"), { nil: null }), attached: fc.boolean() });

const attached = { threadId: "a", attached: true };

export const definition = {
  id: "workspace.persistent-owner",
  law,
  histories: {
    arbitrary: fc.record({ panels: fc.array(panel, { maxLength: 30 }), activeIndex: fc.nat({ max: 30 }) }),
    states: ["equally ranked attached owners"],
    constructed: [
      {
        name: "two attached owners with no active preference",
        enters: ["equally ranked attached owners"],
        build: ({ panels }) => ({
          panels: [attached, attached, ...panels.slice(0, 28)],
          activeIndex: 30,
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [20261206],
    fixed: [
      { name: "attached owner", history: { panels: [{ ...attached, attached: false }, attached, attached], activeIndex: 0 } },
      {
        name: "active attached owner",
        history: { panels: [attached, attached, { threadId: "b", attached: false }, { threadId: "b", attached: false }], activeIndex: 1 },
      },
    ],
  },
  // Any tied owner can survive. Classify the input independently of which leaf survived.
  reached: ({ panels }, _trace, eligible) =>
    eligible.some((group) => group.length > 1 && group.some((index) => panels[index]?.attached)) ? ["equally ranked attached owners"] : [],
  model: eligibleOwners,
  check: (_, trace, eligible) => {
    const kept = trace[0]?.value;
    const valid =
      Array.isArray(kept) && kept.length === eligible.length && eligible.every((group) => group.some((index) => kept.includes(index)));
    return differs("layout", "ownership", valid, true) ?? pass;
  },
  calibrations: [
    {
      name: "active detached leaf wins",
      law: "ownership",
      history: { fixed: "attached owner" },
      corrupt: () => [{ checkpoint: "surviving panels", value: [0] }],
    },
  ],
} satisfies OracleDefinition<Layout, number[][]>;
