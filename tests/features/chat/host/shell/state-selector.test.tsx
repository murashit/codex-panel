// @vitest-environment jsdom

import type { ComponentChild } from "preact";
import { useMemo } from "preact/hooks";
import { act } from "preact/test-utils";
import { describe, expect, it } from "vitest";
import { createActor, fromTransition } from "xstate";
import { type ChatSessionSource, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ChatSessionSnapshot } from "../../../../../src/features/chat/application/state/model";
import type { RuntimeSettingsSnapshot } from "../../../../../src/features/chat/domain/runtime/state";
import { selectChatPanelComposer } from "../../../../../src/features/chat/host/composer/view-projection";
import { displaySelection, observeSelection } from "../../../../../src/features/chat/host/shell/state-selector";
import {
  selectChatPanelThreadStream,
  selectThreadStreamContext,
} from "../../../../../src/features/chat/host/thread-stream/view-projection";
import { selectChatPanelToolbar } from "../../../../../src/features/chat/host/toolbar/view-projection";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";
import { chatComposerSharedValuesFixture, chatToolbarSharedValuesFixture } from "../../support/shared-display-values";
import { sessionFixture, withSessionFixture, withSessionPatch } from "../../support/state";

const composerShared = chatComposerSharedValuesFixture();
const toolbarShared = chatToolbarSharedValuesFixture();
const idleRename = { kind: "idle" } as const;
const composerSelector = (state: ChatSessionSnapshot) => selectChatPanelComposer(state, composerShared);

function useSelection<T extends object>(actor: ChatSessionSource, select: (state: ChatSessionSnapshot) => T) {
  const session = useMemo(() => observeSelection(actor.select((state) => state)), [actor]);
  return useMemo(() => displaySelection(() => select(session.value)), [select, session]).value;
}

describe("session display selections", () => {
  it.each([
    ["composer", composerSelector],
    ["toolbar", (state: ChatSessionSnapshot) => selectChatPanelToolbar(state, toolbarShared, idleRename)],
  ] as const)("keeps %s runtime selection stable until displayed values change", async (_area, selector) => {
    const store = controllableStore(sessionFixture());
    const parent = document.createElement("div");
    let renders = 0;
    // biome-ignore lint/correctness/noComponentHookFactories: The test creates this component once, outside any render.
    function RuntimeValue(): ComponentChild {
      renders += 1;
      return useSelection<RuntimeSettingsSnapshot>(store, selector).active.model;
    }
    await act(async () => renderUiRoot(parent, <RuntimeValue />));
    const initialRenders = renders;
    await act(async () => store.replace(withSessionFixture(store.getSnapshot(), {})));
    expect(renders).toBe(initialRenders);
    const state = store.getSnapshot();
    await act(async () =>
      store.replace(
        withSessionFixture(state, {
          runtime: { ...state.context.runtime, active: { ...state.context.runtime.active, model: "updated-model" } },
        }),
      ),
    );
    expect(parent.textContent).toBe("updated-model");
    unmountUiRoot(parent);
  });

  it("keeps history layout stable when a reader opens a fork menu", () => {
    const actor = createChatSessionActor();
    const session = observeSelection(actor.select((state) => state));
    const layout = displaySelection(() => selectChatPanelThreadStream(session.value));
    const layouts: ReturnType<typeof selectChatPanelThreadStream>[] = [];
    const stop = layout.subscribe((value) => {
      layouts.push(value);
    });
    try {
      actor.send({ type: "ui.thread-stream-fork-menu-set", itemId: "answer" });
      expect(selectThreadStreamContext(actor.getSnapshot()).forkMenuItemId).toBe("answer");
      expect(layouts).toHaveLength(1);
    } finally {
      stop();
      actor.stop();
    }
  });

  it("catches an update between the render read and subscription", async () => {
    const initial = sessionFixture();
    const updated = withSessionPatch(initial, { composer: { draft: "after subscribe" } });
    const store = controllableStore(initial, (current) => {
      current.replace(updated);
    });
    const parent = document.createElement("div");

    await act(async () => {
      renderUiRoot(parent, <ComposerValue store={store} />);
    });

    expect(parent.textContent).toBe("after subscribe");
    unmountUiRoot(parent);
  });

  it("moves the subscription when the store is replaced", async () => {
    const first = controllableStore(sessionFixture({ composer: { draft: "first" } }));
    const second = controllableStore(sessionFixture({ composer: { draft: "second" } }));
    const parent = document.createElement("div");

    await act(async () => {
      renderUiRoot(parent, <ComposerValue store={first} />);
      renderUiRoot(parent, <ComposerValue store={second} />);
    });

    expect(first.listenerCount()).toBe(0);
    expect(second.listenerCount()).toBe(1);
    expect(parent.textContent).toBe("second");

    await act(async () => {
      first.replace(withSessionPatch(first.getSnapshot(), { composer: { draft: "stale" } }));
      second.replace(withSessionPatch(second.getSnapshot(), { composer: { draft: "current" } }));
    });
    expect(parent.textContent).toBe("current");
    await act(async () => unmountUiRoot(parent));
    expect(second.listenerCount()).toBe(0);
  });
});

function ComposerValue({ store }: { store: ChatSessionSource }): ComponentChild {
  return useSelection(store, composerSelector).draft;
}

interface ControllableStore extends ChatSessionSource {
  listenerCount(): number;
  replace(state: ChatSessionSnapshot): void;
  getSnapshot(): ChatSessionSnapshot;
}

function controllableStore(initialState: ChatSessionSnapshot, onSubscribe?: (store: ControllableStore) => void): ControllableStore {
  const actor = createActor(
    fromTransition((_: ChatSessionSnapshot, event: { type: "replace"; state: ChatSessionSnapshot }) => event.state, initialState),
  ).start();
  let subscriptions = 0;
  const store: ControllableStore = {
    getSnapshot: () => actor.getSnapshot().context,
    select(selector, equals) {
      const selected = actor.select((s) => selector(s.context), equals);
      return {
        get: selected.get,
        subscribe(observer) {
          onSubscribe?.(store);
          const subscription = selected.subscribe(typeof observer === "function" ? { next: observer } : observer);
          subscriptions++;
          return {
            unsubscribe() {
              subscriptions--;
              subscription.unsubscribe();
            },
          };
        },
      };
    },
    listenerCount: () => subscriptions,
    replace(state) {
      actor.send({ type: "replace", state });
    },
  };
  return store;
}
