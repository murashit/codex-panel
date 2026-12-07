import { oracleProperty } from "@tanstack/oracles";
import { duplicatePanels } from "../../src/workspace/panel-ownership";
import { definition, type Layout } from "./panel-ownership.model";

oracleProperty<Layout, number[][]>({
  ...definition,
  owns: ["src/workspace/panel-ownership.ts"],
  driver({ panels, activeIndex }: Layout, observe) {
    const leaves = Object.freeze(panels.map((panel, index) => Object.freeze({ ...panel, active: index === activeIndex })));
    const removed = new Set(duplicatePanels(leaves));
    observe(
      "surviving panels",
      leaves.flatMap((leaf, index) => (removed.has(leaf) ? [] : [index])),
    );
  },
});
