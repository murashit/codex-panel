import { setImmediate as nextTask } from "node:timers/promises";
import { expect, vi } from "vitest";

export async function expectPending(operation: Promise<unknown>): Promise<void> {
  const outcome = await Promise.race([operation.then(() => "settled"), nextTask("pending")]);
  expect(outcome).toBe("pending");
}

export type Deferred<T> = PromiseWithResolvers<T>;

export function deferred<T = void>(): Deferred<T> {
  return Promise.withResolvers<T>();
}

export function waitForAsyncWork(assertion: () => void): Promise<void> {
  return vi.waitFor(assertion, { interval: 0 });
}
