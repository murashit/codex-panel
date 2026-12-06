import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { TurnRecord } from "../../../../src/app-server/protocol/turn";
import { readPersistedTitleContext } from "../../../../src/features/threads/app-server/workflow-adapters";
import { appServerTurnFixture } from "../../../support/app-server-records";

import { expectedPages, maxPages } from "./persisted-title-context.model";

const histories: boolean[][] = [];
for (let page = 1; page <= maxPages; page++) {
  const unanswered = Array<boolean>(page).fill(false);
  const answered = [...unanswered.slice(1), true];
  histories.push(unanswered, answered, [...answered, false]);
}
histories.push(Array<boolean>(maxPages + 1).fill(false));

oracleProperty({
  id: "title.persisted-context",
  owns: ["src/features/threads/app-server/workflow-adapters.ts#readPersistedTitleContext"],
  law: {
    statement: "Read full turns oldest first, stopping at the first usable dialogue, the end of history, or the five-page limit.",
    authority: "Title selection and pagination contract established in fd9ffaee7e03 and retained in PR #387.",
    limits: "One completed turn per page, with or without an answer.",
  },
  histories,
  label: (answers) => answers.map((value) => (value ? "Y" : "N")).join(""),
  model: expectedPages,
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
  check: (_history, trace, expected) => differs("pagination", "bounded search", trace, expected) ?? pass,
  calibrations: [
    {
      name: "read past the first complete dialogue",
      history: { enumerated: "Y" },
      law: "bounded search",
      corrupt: (trace) => [...trace.slice(0, 1), ...trace],
    },
  ],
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
