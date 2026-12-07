import { oracleProperty } from "@tanstack/oracles";
import { duplicatePanels } from "../../src/workspace/panel-ownership";
import { definition, type Layout } from "./panel-ownership.model";

oracleProperty<Layout, number[]>({
  ...definition,
  owns: ["src/workspace/panel-ownership.ts"],
  driver({ panels, activeIndex }: Layout, observe) {
    const leaves = Object.freeze(panels.map((panel, index) => Object.freeze({ ...panel, active: index === activeIndex })));
    observe(
      "duplicates",
      [...duplicatePanels(leaves)].map((leaf) => leaves.indexOf(leaf)).sort((a, b) => a - b),
    );
  },
});
