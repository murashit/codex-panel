import { describe, expect, it } from "vitest";

import { createKeyedOperationCoordinator } from "../../../src/shared/async/keyed-operation-coordinator";
import { deferred, waitForAsyncWork } from "../../support/async";

describe("KeyedOperationCoordinator", () => {
  it("keeps queued operations in FIFO order when another arrives during the second operation", async () => {
    const coordinator = createKeyedOperationCoordinator<string>();
    const firstRelease = deferred<void>();
    const secondRelease = deferred<void>();
    const events: string[] = [];

    const first = coordinator.run("key", async () => {
      events.push("first:start");
      await firstRelease.promise;
      events.push("first:end");
    });
    const second = coordinator.run("key", async () => {
      events.push("second:start");
      await secondRelease.promise;
      events.push("second:end");
    });

    await waitForAsyncWork(() => expect(events).toEqual(["first:start"]));
    firstRelease.resolve();
    await first;
    await waitForAsyncWork(() => expect(events).toEqual(["first:start", "first:end", "second:start"]));
    const third = coordinator.run("key", async () => {
      events.push("third");
    });
    await Promise.resolve();
    expect(events).toEqual(["first:start", "first:end", "second:start"]);

    secondRelease.resolve();
    await Promise.all([second, third]);

    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end", "third"]);
  });
});
