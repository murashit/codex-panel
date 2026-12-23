import type { ChatSessionActor } from "../../application/state/actor";
import { capturePanelTargetLease, panelTargetLeaseIsCurrent } from "../../application/state/model";
import type { ChatPanelEnvironment } from "../contracts";
import { conversationIdentity } from "../header/view-projection";

export function observeDesktopNotifications(actor: ChatSessionActor, environment: ChatPanelEnvironment) {
  const notify = (status: string) => {
    if (!environment.plugin.settings().desktopNotifications || activeDocument.hasFocus()) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const state = actor.getSnapshot();
    const { title: body } = conversationIdentity(state, environment.plugin.threadCatalog.activeThreadsSnapshot() ?? []);
    const target = capturePanelTargetLease(state);
    try {
      const notification = new Notification(`Codex Panel · ${status}`, { body });
      notification.onclick = () => {
        if (panelTargetLeaseIsCurrent(actor.getSnapshot(), target)) environment.view.reveal();
      };
    } catch {
      return;
    }
  };
  const completion = actor.on("turn.completed", ({ outcome }) => {
    if (outcome === "completed") notify("Completed");
    if (outcome === "failed") notify("Failed");
  });
  const pending = actor.on("request.queued", ({ kind }) => {
    notify(kind === "approval" ? "Approval required" : "Input requested");
  });
  return () => {
    completion.unsubscribe();
    pending.unsubscribe();
  };
}
