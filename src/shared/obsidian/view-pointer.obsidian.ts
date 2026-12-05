import type { Component, Workspace } from "obsidian";
import { listenDomEvent } from "../ui/events.dom";

export function registerViewPointerDown(
  owner: Component,
  workspace: Workspace,
  root: HTMLElement,
  handler: (event: PointerEvent) => void,
): void {
  const listeners = new Map<Document, () => void>();
  const handlePointer = (event: PointerEvent) => {
    if (event.currentTarget === root.ownerDocument) handler(event);
  };
  const listen = (doc: Document) => {
    if (!listeners.has(doc)) listeners.set(doc, listenDomEvent(doc, "pointerdown", handlePointer));
  };
  listen(workspace.containerEl.ownerDocument);
  workspace.iterateAllLeaves((leaf) => {
    listen(leaf.view.containerEl.ownerDocument);
  });
  owner.registerEvent(
    workspace.on("window-open", (_container, win) => {
      listen(win.document);
    }),
  );
  owner.registerEvent(
    workspace.on("window-close", (_container, win) => {
      listeners.get(win.document)?.();
      listeners.delete(win.document);
    }),
  );
  owner.register(() => {
    for (const remove of listeners.values()) remove();
  });
}
