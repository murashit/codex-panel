import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { listThreads } from "../../../src/app-server/services/threads";
import { threadListRecord } from "../../support/thread-catalog";
import { definition } from "./thread-pagination.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/app-server/services/threads.ts"],
  async driver({ pages, archived, cycleIndex }, observe) {
    const records = pages.map((kinds, index) =>
      kinds.map((kind, row) =>
        threadListRecord({
          id: `thread-${index}-${row}`,
          ephemeral: kind === "ephemeral",
          source: kind === "subagent" ? { subAgent: "review" } : "cli",
        }),
      ),
    );
    for (const cycle of [false, true]) {
      // The server selects a page by cursor. Returning canned replies in call order
      // would let a client advance even if it sent the wrong cursor.
      const pageIndex = new Map<string | null, number>(records.map((_, i) => [i === 0 ? null : `cursor-${i}`, i]));
      const finalCursor = cycle ? `cursor-${1 + (cycleIndex % (records.length - 1))}` : null;
      const request = vi
        .fn()
        .mockImplementation(
          (method: string, params: { cursor?: string; archived: boolean; cwd: string; sortKey: string; sortDirection: string }) => {
            observe("request", [method, params.archived, params.cwd, params.sortKey, params.sortDirection, params.cursor ?? null]);
            const cursor = params.cursor ?? null;
            const index = pageIndex.get(cursor);
            if (index === undefined) throw new Error(`Unexpected or already visited cursor ${cursor}`);
            pageIndex.delete(cursor);
            return Promise.resolve({
              data: records[index],
              nextCursor: index + 1 < records.length ? `cursor-${index + 1}` : finalCursor,
              readStates: null,
              backwardsCursor: null,
            });
          },
        );
      const scan = listThreads({ request }, "/vault", { archived });

      const [result] = await Promise.allSettled([scan]);
      observe("result", [
        result?.status === "fulfilled"
          ? result.value.map((t) => t.id)
          : String(result?.reason?.message).includes("repeated thread list cursor")
            ? "cycle"
            : "unexpected failure",
        pageIndex.size,
      ]);
    }
  },
});
