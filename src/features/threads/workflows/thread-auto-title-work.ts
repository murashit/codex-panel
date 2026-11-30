import { type ActorRefFrom, createActor, fromPromise } from "xstate";
import type { ThreadFact } from "../../../domain/threads/facts";
import type { ThreadTitleContext } from "../../../domain/threads/title";
import type { ThreadTitlePort } from "./ports";
import type { ThreadMutationCommands } from "./thread-mutation-commands";

export interface ThreadAutoTitleWork {
  submit(threadId: string, context: ThreadTitleContext): void;
  applyThreadFact(fact: ThreadFact): void;
  dispose(): void;
}

interface ThreadAutoTitleWorkHost {
  titlePort: ThreadTitlePort;
  mutations: Pick<ThreadMutationCommands, "renameThread">;
}

interface TitleJob {
  host: ThreadAutoTitleWorkHost;
  threadId: string;
  context: ThreadTitleContext;
}
const generateTitle = fromPromise<undefined, TitleJob>(async ({ input: { host, threadId, context }, signal }) => {
  const title = await host.titlePort.generateTitle(context, signal);
  if (title && !signal.aborted) await host.mutations.renameThread(threadId, title, { shouldStart: () => !signal.aborted });
});

export function createThreadAutoTitleWork(host: ThreadAutoTitleWorkHost): ThreadAutoTitleWork {
  const work = new Map<string, ActorRefFrom<typeof generateTitle>>();
  const titled = new Set<string>();
  const unavailable = new Set<string>();
  let disposed = false;
  function recordName(id: string, name: string | null | undefined) {
    if (name?.trim()) {
      titled.add(id);
      work.get(id)?.stop();
    } else titled.delete(id);
  }
  return {
    submit(threadId, context) {
      if (disposed || work.has(threadId) || titled.has(threadId) || unavailable.has(threadId)) return;
      const actor = createActor(generateTitle, { input: { host, threadId, context } });
      work.set(threadId, actor);
      const release = () => {
        work.delete(threadId);
      };
      actor.subscribe({ complete: release, error: release });
      actor.start();
    },
    applyThreadFact(fact) {
      if (disposed) return;
      switch (fact.type) {
        case "thread-upserted":
          unavailable.delete(fact.thread.id);
          recordName(fact.thread.id, fact.thread.name);
          break;
        case "thread-renamed":
          recordName(fact.threadId, fact.name);
          break;
        case "thread-deleted":
        case "thread-archived":
          unavailable.add(fact.threadId);
          work.get(fact.threadId)?.stop();
          break;
        case "thread-unarchived":
          unavailable.delete(fact.threadId);
          break;
        case "thread-pinned":
          break;
      }
    },
    dispose() {
      disposed = true;
      for (const actor of work.values()) actor.stop();
      titled.clear();
      unavailable.clear();
    },
  };
}
