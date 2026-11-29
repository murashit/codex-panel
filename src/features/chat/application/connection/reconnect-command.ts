import { errorMessage } from "../../../../domain/text/error-message";
import type { ChatSessionActor } from "../state/actor";
import type { ThreadResumeActivation } from "../state/model";
import {
  activeThreadId,
  activeThreadState,
  type ChatConnectionPhase,
  capturePanelTargetLease,
  panelTargetLeaseIsCurrent,
  panelThreadId,
} from "../state/model";

const STATUS_RECONNECTING = "Reconnecting...";

export interface ChatReconnectCommandHost {
  sessionActor: ChatSessionActor;
  resetConnectionScope: () => void;
  setStatus: (statusText: string, phase?: ChatConnectionPhase) => void;
  ensureConnected: () => Promise<void>;
  isConnected: () => boolean;
  resumeThread: (threadId: string) => Promise<ThreadResumeActivation | null>;
  addSystemMessage: (text: string) => void;
}

export interface ReconnectPanelOptions {
  beforeTargetReset?: () => void;
}

export function createReconnectPanelCommand(host: ChatReconnectCommandHost): (options?: ReconnectPanelOptions) => Promise<boolean> {
  let activeReconnect: Promise<boolean> | null = null;
  return async (options) => {
    if (activeReconnect) return activeReconnect;
    const operation = reconnectPanel(host, options);
    activeReconnect = operation;
    try {
      return await operation;
    } finally {
      activeReconnect = null;
    }
  };
}

async function reconnectPanel(host: ChatReconnectCommandHost, options: ReconnectPanelOptions = {}): Promise<boolean> {
  const currentState = host.sessionActor.getSnapshot();
  const panelTarget = capturePanelTargetLease(currentState);
  const ephemeral = activeThreadState(currentState)?.lifetime?.kind === "ephemeral";
  const threadId = ephemeral ? null : panelThreadId(currentState);
  if (ephemeral) options.beforeTargetReset?.();
  host.sessionActor.send({ type: "ui.panel-set", panel: null });
  host.resetConnectionScope();
  host.sessionActor.send({ type: "connection.scoped-cleared" });
  host.setStatus(STATUS_RECONNECTING, { kind: "connecting" });

  await host.ensureConnected();
  if (!host.isConnected() || !panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) return false;
  if (!threadId) return true;
  try {
    const activation = await host.resumeThread(threadId);
    if (!activation || !(await activation.hydrate())) return false;
    if (!panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) return false;
    return activeThreadId(host.sessionActor.getSnapshot()) === threadId;
  } catch (error) {
    host.addSystemMessage(errorMessage(error));
    return false;
  }
}
