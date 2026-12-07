import { oracleProperty } from "@tanstack/oracles";
import type { SelectionContextSnapshot } from "../../../../../src/features/chat/application/composer/context-references";
import { captureSelectionContext, selectionContextMatches } from "../../../../../src/features/chat/application/composer/selection-context";
import { reading } from "./selection-context.fixture";
import { definition } from "./selection-context.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/composer/selection-context.ts"],
  driver({ prefix, endings }, observe) {
    const snapshots: SelectionContextSnapshot[] = [];
    for (const ending of endings) snapshots.push(captureSelectionContext(reading(prefix + ending), snapshots));
    const reversed = [...snapshots].reverse();
    const draft = reversed.map(({ marker }) => `${marker}\n${marker.slice(0, -1)}`).join("\n");

    observe(
      "matches",
      selectionContextMatches(draft, snapshots).map(({ snapshot }) => snapshot.reference.text),
    );
  },
});
