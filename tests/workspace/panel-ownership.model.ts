import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../support/oracle-definition";

interface Panel {
  threadId: string | null;
  attached: boolean;
}
export interface Layout {
  panels: Panel[];
  activeIndex: number;
}
export function expectedDuplicates({ panels, activeIndex }: Layout) {
  const groups = new Map<string, number[]>();
  panels.forEach(({ threadId }, index) => {
    if (threadId !== null) groups.set(threadId, [...(groups.get(threadId) ?? []), index]);
  });
  const duplicates: number[] = [];
  for (const group of groups.values()) {
    const attached = group.filter((index) => panels[index]?.attached);
    const candidates = attached.length ? attached : group;
    const owner = candidates.includes(activeIndex) ? activeIndex : candidates[0];
    duplicates.push(...group.filter((index) => index !== owner));
  }
  return duplicates.sort((a, b) => a - b);
}

const panel = fc.record({ threadId: fc.option(fc.constantFrom("a", "b", "c"), { nil: null }), attached: fc.boolean() });

const attached = { threadId: "a", attached: true };

export const definition = {
  id: "workspace.persistent-owner",
  law: {
    statement:
      "Duplicate repair selects only panels that share a persistent thread. Prefer an attached owner, then the active leaf among equally eligible owners, then the first eligible leaf.",
    authority: "docs/design.md — independent working surfaces and existing workspace repair contract.",
    limits: "Layout of up to 30 panels, three persistent threads.",
  },
  histories: {
    arbitrary: fc.record({ panels: fc.array(panel, { maxLength: 30 }), activeIndex: fc.nat({ max: 30 }) }),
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
  model: expectedDuplicates,
  check: (_, trace, expected) => differs("layout", "ownership", trace, [{ checkpoint: "duplicates", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "active detached leaf wins",
      law: "ownership",
      history: { fixed: "attached owner" },
      corrupt: () => [{ checkpoint: "duplicates", value: [1, 2] }],
    },
  ],
} satisfies OracleDefinition<Layout>;
