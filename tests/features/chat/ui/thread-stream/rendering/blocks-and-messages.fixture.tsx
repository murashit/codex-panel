import { Component } from "obsidian";
import { onTestFinished } from "vitest";
import { createChatSessionActor } from "../../../../../../src/features/chat/application/state/actor";
import type { ThreadStreamItem } from "../../../../../../src/features/chat/domain/thread-stream/items";
import { createChatThreadStreamDependencies } from "../../../../../../src/features/chat/host/thread-stream/context.obsidian";
import { sessionFixture } from "../../../support/state";
import { projectThreadStream, serverRequestActionsFixture, threadStreamActionsFixture } from "../../../support/thread-stream-dependencies";
import { transcriptFromItems } from "../../../support/transcript";
import { renderThreadStreamBlocksInAct } from "./test-helpers";

export function renderConversation(items: ThreadStreamItem[]) {
  const sessionActor = createChatSessionActor(
    sessionFixture({ activeThread: { id: "thread" }, threadStream: { history: transcriptFromItems(items) } }),
  );
  const owner = new Component();
  owner.load();
  onTestFinished(() => {
    sessionActor.stop();
    owner.unload();
  });
  const actions = threadStreamActionsFixture();
  const dependencies = createChatThreadStreamDependencies({
    app: {} as never,
    owner,
    vaultPath: "/vault",
    panelId: "panel",
    sessionActor,
    actions,
    loadOlderTurns: () => {},
    requests: { actions: serverRequestActionsFixture(), consumeAutoFocus: () => false },
  });
  const parent = document.createElement("div");
  const render = () => renderThreadStreamBlocksInAct(parent, projectThreadStream(sessionActor.getSnapshot(), dependencies));
  render();
  return { parent, render, actions };
}
