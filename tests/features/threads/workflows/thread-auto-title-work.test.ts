import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "../../../support/async";
import { panelThreadFixture } from "../../../support/panel-thread";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";

describe("thread auto-title work", () => {
  it("aborts in-flight generation when its execution runtime is disposed", async () => {
    const generation = deferred<string | null>();
    const fixture = workFixture(() => generation.promise);

    fixture.work.submit("thread", titleContext());
    await vi.waitFor(() => expect(fixture.generateTitle).toHaveBeenCalledOnce());
    const signal = fixture.generateTitle.mock.calls[0]?.[1];

    fixture.work.dispose();
    expect(signal?.aborted).toBe(true);
    generation.resolve("Stale title");
    await nextTurn();

    expect(fixture.renameThread).not.toHaveBeenCalled();
  });

  it("does not start duplicate generation while title work is in flight", async () => {
    const fixture = workFixture(() => Promise.resolve("Generated title"));

    fixture.work.submit("thread", titleContext());
    fixture.work.submit("thread", titleContext());
    await vi.waitFor(() => expect(fixture.renameThread).toHaveBeenCalledOnce());

    expect(fixture.generateTitle).toHaveBeenCalledOnce();
    expect(fixture.renameThread).toHaveBeenCalledWith("thread", "Generated title", expect.any(AbortSignal));
  });

  it("does not start work after a titled thread fact is observed", () => {
    const fixture = workFixture(() => Promise.resolve("Generated title"));

    fixture.work.applyThreadFact({
      type: "thread-upserted",
      thread: panelThreadFixture({ id: "thread", preview: "Thread preview", name: "Existing title" }),
    });
    fixture.work.submit("thread", titleContext());

    expect(fixture.generateTitle).not.toHaveBeenCalled();
  });

  it.each(["empty", "generation failure", "rename failure"])("can name the same thread after %s", async (outcome) => {
    const fixture = workFixture(() => Promise.resolve("Retry title"));
    if (outcome === "empty") fixture.generateTitle.mockResolvedValueOnce("");
    else if (outcome === "generation failure") fixture.generateTitle.mockRejectedValueOnce(new Error("Generation failed"));
    else {
      fixture.generateTitle.mockResolvedValueOnce("First title");
      fixture.renameThread.mockRejectedValueOnce(new Error("Rename failed"));
    }

    fixture.work.submit("thread", titleContext());
    await nextTurn();
    expect(fixture.renameThread).toHaveBeenCalledTimes(outcome === "rename failure" ? 1 : 0);
    fixture.work.submit("thread", titleContext());
    await vi.waitFor(() => expect(fixture.renameThread).toHaveBeenLastCalledWith("thread", "Retry title", expect.any(AbortSignal)));
  });
});
