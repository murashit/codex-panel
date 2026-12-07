import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { TurnRecord } from "../../../../src/app-server/protocol/turn";
import { readPersistedTitleContext } from "../../../../src/features/threads/app-server/workflow-adapters";
import { appServerTurnFixture } from "../../../support/app-server-records";
import { definition } from "./persisted-title-context.model";

oracleProperty({
  ...definition,
  owns: ["src/features/threads/app-server/workflow-adapters.ts#readPersistedTitleContext"],
  async driver(answers, observe) {
    const pages = new Map(
      answers.map((withAnswer, index) => [
        index === 0 ? null : `cursor-${index}`,
        { data: [turn(index, withAnswer)], nextCursor: index + 1 < answers.length ? `cursor-${index + 1}` : null },
      ]),
    );
    const request = vi.fn().mockImplementation(async (method, params) => {
      observe("read", [method, params.threadId, params.sortDirection, params.itemsView, params.cursor]);
      const page = pages.get(params.cursor);
      if (!page) throw new Error("Unexpected title history cursor");
      pages.delete(params.cursor);
      return page;
    });
    try {
      observe("title context", await readPersistedTitleContext({ request }, "thread"));
    } catch (error) {
      observe("read failed", error instanceof Error ? error.message : String(error));
    }
  },
});

function turn(index: number, withAnswer: boolean): TurnRecord {
  return appServerTurnFixture({
    id: `turn-${index}`,
    status: "completed",
    itemsView: "full",
    startedAt: 1,
    completedAt: 2,
    durationMs: 1,
    items: [
      { type: "userMessage", id: "user", clientId: null, content: [{ type: "text", text: `Request ${index}`, text_elements: [] }] },
      ...(withAnswer ? [{ type: "plan" as const, id: "plan", text: `Answer ${index}` }] : []),
    ],
  });
}
