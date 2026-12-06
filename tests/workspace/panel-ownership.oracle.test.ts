import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { duplicatePanels } from "../../src/workspace/panel-ownership";
import { expectedDuplicates, type Layout } from "./panel-ownership.model";

const panel = fc.record({ threadId: fc.option(fc.constantFrom("a", "b", "c"), { nil: null }), attached: fc.boolean() });
const attached = { threadId: "a", attached: true };
oracleProperty<Layout, number[]>({
  id: "workspace.persistent-owner",
  owns: ["src/workspace/panel-ownership.ts"],
  law: {
    statement:
      "Drafts survive duplicate repair. Each persistent thread keeps its attached owner, preferring the active leaf among equals and then the first eligible leaf.",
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
  driver({ panels, activeIndex }: Layout, observe) {
    const leaves = Object.freeze(panels.map((panel, index) => Object.freeze({ ...panel, active: index === activeIndex })));
    observe(
      "duplicates",
      [...duplicatePanels(leaves)].map((leaf) => leaves.indexOf(leaf)).sort((a, b) => a - b),
    );
  },
  check: (_, trace, expected) => differs("layout", "ownership", trace, [{ checkpoint: "duplicates", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "active detached leaf wins",
      law: "ownership",
      history: { fixed: "attached owner" },
      corrupt: () => [{ checkpoint: "duplicates", value: [1, 2] }],
    },
  ],
});
