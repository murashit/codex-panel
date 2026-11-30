import { computed, type ReadonlySignal } from "@preact/signals";
import type { Readable } from "xstate";
import { isObjectValue } from "../../../../domain/objects/object-value";
import { observedSignal } from "../../../../shared/ui/observed-signal";

export function observeSelection<T>(source: Readable<T>): ReadonlySignal<T> {
  return observedSignal(source.get(), (publish) => {
    const subscription = source.subscribe(publish);
    publish(source.get());
    return () => {
      subscription.unsubscribe();
    };
  });
}

/** The selectors return records. Keep their identity across unrelated actor events. */
export function displaySelection<T extends object>(read: () => T): ReadonlySignal<T> {
  let previous: T | undefined;
  return computed(() => {
    const next = read();
    if (previous !== undefined && shallowEqual(previous, next)) return previous;
    previous = next;
    return next;
  });
}

function shallowEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isObjectValue(left) || !isObjectValue(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.is(left[key], right[key]));
}
