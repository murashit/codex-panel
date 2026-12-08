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

export function createThreadAutoTitleWork(host: ThreadAutoTitleWorkHost): ThreadAutoTitleWork {
  const work = new Map<string, AbortController>();
  const titled = new Set<string>();
  const unavailable = new Set<string>();
  let disposed = false;
  const eligible = (id: string) => !titled.has(id) && !unavailable.has(id);
  function recordName(id: string, name: string | null | undefined) {
    if (name?.trim()) titled.add(id);
    else titled.delete(id);
  }
  async function generate(id: string, context: ThreadTitleContext, job: AbortController) {
    try {
      const title = await host.titlePort.generateTitle(context, job.signal);
      if (title && !job.signal.aborted) await host.mutations.renameThread(id, title, job.signal);
    } catch {
      // Automatic naming is best-effort. A later completion may retry.
    } finally {
      if (work.get(id) === job) work.delete(id);
    }
  }
  return {
    submit(threadId, context) {
      if (disposed || work.has(threadId) || !eligible(threadId)) return;
      const job = new AbortController();
      work.set(threadId, job);
      void generate(threadId, context, job);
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
      if (!eligible(id)) {
        const job = work.get(id);
        work.delete(id);
        job?.abort();
      }
    },
    dispose() {
      disposed = true;
      for (const job of work.values()) job.abort();
      work.clear();
      titled.clear();
      unavailable.clear();
    },
  };
}
