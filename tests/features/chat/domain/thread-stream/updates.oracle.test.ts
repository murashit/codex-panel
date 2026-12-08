import { isDeepStrictEqual } from "node:util";
import { oracleProperty } from "@tanstack/oracles";
import { transcriptFromItems } from "../../support/transcript";
import { commandItem } from "./updates.fixture";
import { definition } from "./updates.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/domain/thread-stream/transcript.ts", "src/features/chat/domain/thread-stream/updates.ts"],
  driver({ ids, targetId, previousOutput, nextOutput }, observe) {
    const items = ids.map((id) => ({ ...commandItem(String(id), "Running"), output: id === targetId ? previousOutput : `running ${id}` }));
    const originals = structuredClone(items.filter((row) => row.id !== String(targetId)));
    const next = { ...commandItem(String(targetId), "Completed"), output: nextOutput, executionState: "completed" as const };
    const result = transcriptFromItems(items).upsert(next).items;
    observe("upsert", {
      rows: result.map((row) => (row.kind === "command" ? [row.id, row.statusLabel, row.executionState ?? null, row.output] : [row.kind])),
      unchanged: isDeepStrictEqual(
        result.filter((row) => row.id !== String(targetId)),
        originals,
      ),
    });
  },
});
