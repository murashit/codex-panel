import { vi } from "vitest";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ThreadCommandEffects, ThreadCommandsHost } from "../../../../../src/features/chat/application/threads/thread-commands";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { sessionFixture } from "../../support/state";
import { withStableItems } from "../../support/thread-stream";

export function turnItems(): ThreadStreamItem[] {
  return ["one", "two", "three"].flatMap((text, index) => {
    const number = index + 1;
    const turnId = `turn-${number}`;
    return [userDialogueFixture(`u${number}`, text, { turnId }), assistantDialogueFixture(`a${number}`, `${text} answer`, { turnId })];
  });
}

export function hostMock({
  items,
  activeThread,
}: {
  items: ThreadStreamItem[];
  activeThread?: NonNullable<Parameters<typeof sessionFixture>[0]>["activeThread"];
}) {
  const sessionActor = createChatSessionActor(withStableItems(sessionFixture(activeThread ? { activeThread } : undefined), items));
  return {
    sessionActor,
    effects: { compactThread: vi.fn<ThreadCommandEffects["compactThread"]>().mockResolvedValue(completed(undefined)) },
    mutations: {
      archiveThread: vi.fn<ThreadCommandsHost["mutations"]["archiveThread"]>().mockResolvedValue(undefined),
      renameThread: vi.fn<ThreadCommandsHost["mutations"]["renameThread"]>().mockResolvedValue(undefined),
      setThreadPinned: vi.fn<ThreadCommandsHost["mutations"]["setThreadPinned"]>().mockResolvedValue(undefined),
    },
    ensureConnected: vi.fn<ThreadCommandsHost["ensureConnected"]>().mockResolvedValue(true),
    addSystemMessage: vi.fn(),
    setStatus: vi.fn(),
    openForkDraft: vi.fn<ThreadCommandsHost["openForkDraft"]>().mockImplementation(async (preparation, inNewPanel) => {
      if (!inNewPanel) sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    }),
  } satisfies ThreadCommandsHost;
}
export function completed<T>(value: T): EffectOutcome<T> {
  return { kind: "completed", value };
}
