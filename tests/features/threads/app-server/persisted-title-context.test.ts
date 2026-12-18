import { expect, it, vi } from "vitest";
import { readPersistedTitleContext } from "../../../../src/features/threads/app-server/workflow-adapters";
import { appServerCompletedTurnFixture, appServerUserMessageFixture } from "../../../support/app-server-records";

it.each([
  { answers: [false, true, true], firstAnswer: 1, pages: 2 },
  { answers: [false, false, false, false, true], firstAnswer: 4, pages: 5 },
  { answers: [false, false, false, false, false, true], firstAnswer: null, pages: 5 },
  { answers: [false], firstAnswer: null, pages: 1 },
])("uses the earliest usable dialogue within the page limit ($answers)", async ({ answers, firstAnswer, pages }) => {
  const request = vi.fn().mockImplementation(async (_method, params) => {
    const index = Number(params.cursor ?? 0);
    expect(params).toMatchObject({ threadId: "thread", sortDirection: "asc", itemsView: "full" });
    return { data: [turn(index, answers[index] === true)], nextCursor: index + 1 < answers.length ? String(index + 1) : null };
  });
  const context = await readPersistedTitleContext({ request }, "thread");
  expect(context).toEqual(
    firstAnswer === null ? null : { userRequest: `Request ${firstAnswer}`, assistantResponse: `Answer ${firstAnswer}` },
  );
  expect(request).toHaveBeenCalledTimes(pages);
});

function turn(index: number, withAnswer: boolean) {
  return appServerCompletedTurnFixture(
    [
      appServerUserMessageFixture("user", `Request ${index}`),
      ...(withAnswer ? [{ type: "plan" as const, id: "plan", text: `Answer ${index}` }] : []),
    ],
    { id: `turn-${index}`, startedAt: 1, completedAt: 2, durationMs: 1 },
  );
}
