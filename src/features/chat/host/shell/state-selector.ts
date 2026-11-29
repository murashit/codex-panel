import { useLayoutEffect, useMemo, useReducer, useRef } from "preact/hooks";
import { isObjectValue } from "../../../../domain/objects/object-value";
import type { ChatSessionSource } from "../../application/state/actor";
import type { ChatSessionSnapshot } from "../../application/state/model";

type ChatSelector<Selection> = (state: ChatSessionSnapshot) => Selection;

export function useChatSelector<Selection extends object>(actor: ChatSessionSource, selector: ChatSelector<Selection>): Selection {
  const selected = useMemo(() => actor.select(selector, shallowEqual), [actor, selector]);
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const current = selected.get();
  const rendered = useRef(current);
  if (!shallowEqual(rendered.current, current)) rendered.current = current;
  useLayoutEffect(() => {
    const update = (next: Selection) => {
      if (!shallowEqual(rendered.current, next)) {
        rendered.current = next;
        refresh(undefined);
      }
    };
    const subscription = selected.subscribe(update);
    update(selected.get());
    return () => {
      subscription.unsubscribe();
    };
  }, [selected]);
  return rendered.current;
}

function shallowEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isObjectValue(left) || !isObjectValue(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.is(left[key], right[key]));
}
