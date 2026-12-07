import { expect, it } from "vitest";
import { OwnerLifetime } from "../../../src/shared/async/owner-lifetime";

it("retires in-flight work permanently and starts a fresh lifetime on reactivation", () => {
  const owner = new OwnerLifetime();
  const first = owner.signal;
  owner.activate();
  expect(owner.signal).toBe(first);
  owner.dispose();
  owner.dispose();
  expect(first.aborted).toBe(true);
  owner.activate();
  expect(owner.signal.aborted).toBe(false);
  expect(first.aborted).toBe(true);
});
