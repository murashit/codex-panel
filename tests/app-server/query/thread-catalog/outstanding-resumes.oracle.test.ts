import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { deferred } from "../../../support/async";
import { eventOrders } from "../../../support/event-orders";
import { panelThreadFixture } from "../../../support/panel-thread";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { expectedCatalog, type History } from "./outstanding-resumes.model";

const ids = ["a", "b"] as const;
const facts = ["archive", "rename", "clear", "pin", "unpin"] as const;
const histories: History[] = facts.flatMap((fact) =>
  ids.flatMap((second) =>
    ids.flatMap((target) => eventOrders("first reply", "second reply", "fact").map(({ order }) => ({ second, target, fact, order }))),
  ),
);
for (const fact of ["rename", "pin", "archive"] as const) {
  histories.push({ second: "b", target: "a", fact, order: ["first reply", "second reply"], duringFirstReply: true });
}
histories.push(
  { second: "a", target: "a", fact: "rename", order: ["fact", "pin", "first reply", "second reply"] },
  { second: "a", target: "a", fact: "pin", order: ["fact", "rename", "first reply", "second reply"] },
);
oracleProperty({
  id: "catalog.outstanding-resumes",
  owns: ["src/app-server/query/thread-catalog/thread-catalog.ts"],
  law: {
    statement:
      "A confirmed name or pin change supersedes that field in later resume replies. Archived threads stay removed and other threads still publish.",
    authority: "docs/design.md — Which state wins; cbcd8366.",
    limits: "Two outstanding reads and up to two later facts, including a fact delivered during publication, two thread IDs.",
  },
  histories,
  label: ({ second, target, fact, order, duringFirstReply }: History) =>
    [fact, second, target, ...(duringFirstReply ? ["during publication"] : []), ...order].join("/"),
  model: expectedCatalog,
  async driver({ second, target, fact, order, duringFirstReply }, observe) {
    function apply(change: History["fact"]) {
      if (change === "archive") catalog.facts.apply({ type: "thread-archived", threadId: target });
      else if (change === "pin" || change === "unpin")
        catalog.facts.apply({ type: "thread-pinned", threadId: target, isPinned: change === "pin" });
      else catalog.facts.apply({ type: "thread-renamed", threadId: target, name: change === "rename" ? "confirmed" : null });
    }
    const { catalog } = threadCatalogFixture(async () => ids.map((id) => threadListRecord({ id, name: "listed" })), {
      onPublishedFacts(facts) {
        if (duringFirstReply && facts.some((f) => f.type === "thread-upserted" && f.thread.id === "a")) apply(fact);
      },
    });
    await catalog.fetchActiveThreads();
    if (fact === "unpin") catalog.facts.apply({ type: "thread-pinned", threadId: target, isPinned: true });
    function start(id: string) {
      const gate = deferred<void>();
      const done = catalog.withResumePublication(id, async (publish) => {
        await gate.promise;
        return publish(panelThreadFixture({ id, name: "resumed", isPinned: id === target && fact === "unpin" }));
      });
      return async () => {
        gate.resolve();
        const row = await done;
        observe("publication", row ? [row.id, row.name, row.isPinned === true] : null);
      };
    }
    const replies = { "first reply": start("a"), "second reply": start(second) };
    for (const step of order) {
      if (step === "first reply" || step === "second reply") {
        await replies[step]();
      } else {
        apply(step === "fact" ? fact : step);
      }
      const visible = catalog
        .activeThreadsSnapshot()
        ?.map(({ id, name, isPinned }) => [id, name, isPinned === true])
        .sort();
      observe(step, visible);
    }
  },
  check: (_, trace, expected) => differs("visible catalog", "confirmed facts", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late reply clears a confirmed pin",
      law: "confirmed facts",
      history: {
        enumerated: histories.findIndex((h) => h.fact === "pin" && h.second === "a" && h.target === "a" && h.order[0] === "fact"),
      },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "first reply"
            ? {
                ...entry,
                value: [
                  ["a", "resumed", false],
                  ["b", "listed", false],
                ],
              }
            : entry,
        ),
    },
    {
      name: "caller receives the previous pin while the catalog is correct",
      law: "confirmed facts",
      history: { enumerated: histories.findIndex((h) => h.fact === "pin" && h.duringFirstReply) },
      corrupt: (trace) => trace.map((entry, index) => (index === 0 ? { ...entry, value: ["a", "resumed", false] } : entry)),
    },
    {
      name: "archived row resurrected",
      law: "confirmed facts",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "fact"
            ? {
                ...entry,
                value: [
                  ["a", "resumed", false],
                  ["b", "listed", false],
                ],
              }
            : entry,
        ),
    },
  ],
});
