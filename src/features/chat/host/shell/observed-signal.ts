import { type ReadonlySignal, signal } from "@preact/signals";

export function observedSignal<T>(initial: T, observe: (publish: (value: T) => void, current: () => T) => () => void): ReadonlySignal<T> {
  let stop: (() => void) | undefined;
  return signal(initial, {
    watched() {
      let active = true;
      this.value = initial;
      const unsubscribe = observe(
        (value) => {
          if (active) this.value = value;
        },
        () => this.peek(),
      );
      stop = () => {
        active = false;
        unsubscribe();
      };
    },
    unwatched() {
      const unsubscribe = stop;
      stop = undefined;
      unsubscribe?.();
    },
  });
}
