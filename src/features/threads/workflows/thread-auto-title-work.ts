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
  if (title && !signal.aborted) await host.mutations.renameThread(threadId, title, signal);
});

export function createThreadAutoTitleWork(host: ThreadAutoTitleWorkHost): ThreadAutoTitleWork {
  const work = new Map<string, ActorRefFrom<typeof generateTitle>>();
  const titled = new Set<string>();
  const unavailable = new Set<string>();
  let disposed = false;
  const eligible = (id: string) => !titled.has(id) && !unavailable.has(id);
  function recordName(id: string, name: string | null | undefined) {
    if (name?.trim()) titled.add(id);
    else titled.delete(id);
  }
  return {
    submit(threadId, context) {
      if (disposed || work.has(threadId) || !eligible(threadId)) return;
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
      const id = fact.type === "thread-upserted" ? fact.thread.id : fact.threadId;
      switch (fact.type) {
        case "thread-upserted":
          unavailable.delete(id);
          recordName(id, fact.thread.name);
          break;
        case "thread-renamed":
          recordName(id, fact.name);
          break;
        case "thread-deleted":
        case "thread-archived":
          unavailable.add(id);
          break;
        case "thread-unarchived":
          unavailable.delete(id);
          break;
        case "thread-pinned":
          return;
      }
      if (!eligible(id)) work.get(id)?.stop();
    },
    dispose() {
      disposed = true;
      for (const actor of work.values()) actor.stop();
      titled.clear();
      unavailable.clear();
    },
  };
}
