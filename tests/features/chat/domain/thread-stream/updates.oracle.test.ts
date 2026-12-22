/**
 * Completing an existing command updates it in place. Missing final output leaves streamed output intact.
 *
 * ```ts
 * transcript.upsert(completed) // → neighboring commands keep their order and details
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { detailView } from "../../../../../src/features/chat/ui/thread-stream/detail-view";
import { transcriptFromItems } from "../../support/transcript";
import { commandItem } from "./updates.fixture";
import { definition } from "./updates.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/domain/thread-stream/transcript.ts#ThreadTranscript.upsert",
    "src/features/chat/domain/thread-stream/transcript.ts#ThreadTranscript.items",
    "src/features/chat/domain/thread-stream/updates.ts#mergeThreadStreamItem",
    "src/features/chat/domain/thread-stream/updates.ts#mergeOutput",
  ],
  driver({ ids, targetId, previousOutput, nextOutput }, observe) {
    const work = (id: number, label: string) => ({
      ...commandItem(String(id), label),
      command: `command ${id}`,
      cwd: `/work/${id}`,
    });
    const items = ids.map((id) => ({
      ...work(id, "Running"),
      output: id === targetId ? previousOutput : `running ${id}`,
      executionState: "running" as const,
    }));
    const next = {
      ...work(targetId, "Completed"),
      ...(nextOutput === undefined ? {} : { output: nextOutput }),
      executionState: "completed" as const,
    };
    const result = transcriptFromItems(items).upsert(next).items;
    observe(
      "work details",
      result.map((row) => {
        if (row.kind !== "command") return [row.kind];
        const view = detailView(row, "/vault");
        const fields = view.sections.flatMap((section) => (section.kind === "kv" ? section.rows : []));
        const field = (key: string) => fields.find((entry) => entry.key === key)?.value;
        const output = view.sections.flatMap((section) => (section.kind === "output" ? [section.body] : [])).join("");
        return [row.id, field("command"), field("cwd"), field("status"), view.state, output];
      }),
    );
  },
});
