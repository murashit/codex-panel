import { expect, it, vi } from "vitest";
import { observedSignal } from "../../../../../src/features/chat/host/shell/observed-signal";

it("shares one observation until the last reader leaves and ignores late updates after resubscription", () => {
  const observations = new Set<(value: string) => void>();
  const value = observedSignal("loading", (publish) => {
    observations.add(publish);
    return () => observations.delete(publish);
  });
  const first = value.subscribe(() => {});
  const secondReader = vi.fn();
  const second = value.subscribe(secondReader);
  expect(observations.size).toBe(1);
  const [publishOld] = observations;
  if (!publishOld) throw new Error("Missing observation");
  first();
  for (const publish of observations) publish("first result");
  expect(secondReader).toHaveBeenLastCalledWith("first result");
  second();
  expect(observations.size).toBe(0);

  const current = vi.fn();
  const unsubscribe = value.subscribe(current);
  try {
    expect(current).toHaveBeenLastCalledWith("loading");
    for (const publish of observations) publish("new result");
    publishOld("late result");
    expect(current).toHaveBeenLastCalledWith("new result");
  } finally {
    unsubscribe();
  }
});
