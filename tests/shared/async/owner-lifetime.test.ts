import { describe, expect, it } from "vitest";

import { OwnerLifetime } from "../../../src/shared/async/owner-lifetime";

describe("OwnerLifetime", () => {
  it("keeps activation and disposal idempotent while invalidating and rotating the owned signal", () => {
    const lifetime = new OwnerLifetime();
    const first = lifetime.signal;

    expect(first.aborted).toBe(false);

    lifetime.activate();
    expect(lifetime.signal).toBe(first);

    lifetime.dispose();

    expect(first.aborted).toBe(true);

    lifetime.dispose();
    expect(lifetime.signal.aborted).toBe(true);

    lifetime.activate();
    const second = lifetime.signal;

    expect(second).not.toBe(first);
    expect(second.aborted).toBe(false);
    expect(first.aborted).toBe(true);
    lifetime.activate();

    expect(lifetime.signal).toBe(second);
  });
});
