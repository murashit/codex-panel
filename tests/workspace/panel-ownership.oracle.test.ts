/**
 * Duplicate repair prefers attached panels and then the active leaf. Either owner may survive a tie.
 *
 * ```ts
 * duplicatePanels(leaves) // → excludes the sole owner of a persistent thread
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { duplicatePanels } from "../../src/workspace/panel-ownership";
import { definition, type Layout } from "./panel-ownership.model";

oracleProperty<Layout, number[][]>({
  ...definition,
  check: definition.check,
  owns: ["src/workspace/panel-ownership.ts"],
  driver({ panels, activeIndex }: Layout, observe) {
    const leaves = Object.freeze(panels.map((panel, index) => Object.freeze({ ...panel, active: index === activeIndex })));
    let removed: ReadonlySet<(typeof leaves)[number]>;
    try {
      removed = new Set(duplicatePanels(leaves));
    } catch (error) {
      observe("repair failed", String(error));
      return;
    }
    observe(
      "surviving panels",
      leaves.flatMap((leaf, index) => (removed.has(leaf) ? [] : [index])),
    );
  },
});
