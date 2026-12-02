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
  );
});

it("keeps the first attached panel when the active duplicate is only a restored leaf", () => {
  const restored = { threadId: "a", attached: false, active: true };
  const attached = { threadId: "a", attached: true, active: false };
  const later = { ...attached, leaf: "later" };
  const panels = [restored, attached, later];
  const duplicates = duplicatePanels(panels);
  expect(panels.filter((panel) => !duplicates.has(panel))).toEqual([attached]);
});

it("keeps the active attached panel and the first restored panel of a different thread", () => {
  const first = { threadId: "a", attached: true, active: false };
  const active = { ...first, active: true };
  const restored = { threadId: "b", attached: false, active: false };
  const later = { ...restored, leaf: "later" };
  const panels = [first, active, restored, later];
  const duplicates = duplicatePanels(panels);
  expect(panels.filter((panel) => !duplicates.has(panel))).toEqual([active, restored]);
});
