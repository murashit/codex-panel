import * as fc from "fast-check";
import { expect, it } from "vitest";
import { duplicatePanels } from "../../src/workspace/panel-ownership";

it("retains drafts and exactly one owner per thread, preferring attached panels then the active panel", () => {
  const panel = fc.record({
    threadId: fc.option(fc.constantFrom("a", "b", "c"), { nil: null }),
    attached: fc.boolean(),
  });
  fc.assert(
    fc.property(fc.array(panel, { maxLength: 30 }), fc.nat({ max: 30 }), (specs, activeIndex) => {
      const panels = Object.freeze(specs.map((spec, index) => Object.freeze({ ...spec, active: index === activeIndex })));
      const duplicates = duplicatePanels(panels);
      const retained = panels.filter((entry) => !duplicates.has(entry));

      for (const draft of panels.filter((entry) => entry.threadId === null)) expect(duplicates.has(draft)).toBe(false);
      for (const threadId of new Set(specs.map((entry) => entry.threadId))) {
        if (threadId === null) continue;
        const group = panels.filter((entry) => entry.threadId === threadId);
        const attached = group.filter((entry) => entry.attached);
        const candidates = attached.length ? attached : group;
        const owners = retained.filter((entry) => entry.threadId === threadId);
        expect(owners).toHaveLength(1);
        expect(owners[0]).toBe(candidates.find((entry) => entry.active) ?? candidates[0]);
      }
      expect([...duplicates].every((entry) => panels.includes(entry))).toBe(true);
    }),
    {
      examples: [
        // The active restored leaf loses to the first attached panel, including when attached panels tie.
        [
          [
            { threadId: "a", attached: false },
            { threadId: "a", attached: true },
            { threadId: "a", attached: true },
          ],
          0,
        ],
        // Among equally attached or restored panels, the active panel wins; other threads retain their first owner.
        [
          [
            { threadId: "a", attached: true },
            { threadId: "a", attached: true },
            { threadId: "b", attached: false },
            { threadId: "b", attached: false },
          ],
          1,
        ],
      ],
    },
  );
});
