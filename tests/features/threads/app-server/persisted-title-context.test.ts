import * as fc from "fast-check";
import { expect, it, vi } from "vitest";
import type { TurnRecord } from "../../../../src/app-server/protocol/turn";
import { readPersistedTitleContext } from "../../../../src/features/threads/app-server/workflow-adapters";
import { appServerTurnFixture } from "../../../support/app-server-records";

it("uses the earliest complete dialogue within the first five pages for a suggested title", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (answers) => {
      const pages = new Map(
        answers.map((withAnswer, i) => [
          i === 0 ? null : `cursor-${i}`,
          { data: [turn(i, withAnswer)], nextCursor: i + 1 < answers.length ? `cursor-${i + 1}` : null },
        ]),
      );
      const request = vi.fn().mockImplementation(async (method, params) => {
        expect(method).toBe("thread/turns/list");
        expect(params).toMatchObject({ threadId: "thread", sortDirection: "asc", itemsView: "full" });
        const page = pages.get(params.cursor);
        if (!page) throw new Error("Unexpected title history cursor");
        pages.delete(params.cursor);
        return page;
      });
      const first = answers.slice(0, 5).indexOf(true);
      await expect(readPersistedTitleContext({ request }, "thread")).resolves.toEqual(
        first < 0 ? null : { userRequest: `Request ${first}`, assistantResponse: `Answer ${first}` },
      );
      expect(request).toHaveBeenCalledTimes(first < 0 ? Math.min(answers.length, 5) : first + 1);
    }),
    { examples: [[[false]], [[false, false, false, false, true]], [[false, false, false, false, false, true]], [[true, true]]] },
  );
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
