type Phase = "idle" | "starting" | "readyReply" | "publishing" | "connected" | "failedReply" | "exited" | "settling";

export function expectedConnection(events: { kind: string; slot: number; flush: string }[]) {
  let count = 0;
  let phase: Phase = "idle";
  let calls = 0;
  let firstCaller = 0;
  const staleCallers: number[] = [];
  const boundaries = events.map(({ kind, slot, flush }) => {
    const latest = count > 0 && slot % count === count - 1;
    const running = latest && ["starting", "readyReply", "publishing", "connected", "failedReply"].includes(phase);
    const deliveryDelta = Number(running && ["notify", "request", "log"].includes(kind));

    if (kind === "connect" && phase === "idle") {
      firstCaller = calls;
      count++;
      phase = "starting";
    } else if (kind === "disconnect") {
      if (phase === "publishing") {
        for (let caller = firstCaller; caller < calls; caller++) staleCallers.push(caller);
      }
      phase = "idle";
    } else if (latest && phase === "starting" && kind === "ready") {
      phase = "readyReply";
    } else if (latest && phase === "starting" && kind === "fail") {
      phase = "failedReply";
    } else if (running && kind === "exit") {
      phase = phase === "connected" || phase === "publishing" ? "idle" : "exited";
    }

    if (kind === "connect") calls += 2;

    // The RPC settles first. A failed attempt becomes retryable when its owner
    // receives the rejection on the following microtask.
    if (flush !== "none") {
      if (phase === "publishing") phase = "connected";
      else if (phase === "readyReply") phase = flush === "turn" ? "connected" : "publishing";
      else if (phase === "settling") phase = "idle";
      else if (phase === "failedReply" || phase === "exited") phase = flush === "turn" ? "idle" : "settling";
    }
    return {
      checkpoint: "boundary",
      value: { kind, running, deliveryDelta, addedByDuplicate: 0, liveLimitExceeded: false, retiredCurrent: false, failures: 0 },
    };
  });
  return {
    staleCallers,
    trace: [
      ...boundaries,
      { checkpoint: "retired callers", value: staleCallers.map(() => "stale") },
      { checkpoint: "recovered", value: ["/tmp/recovered", true, true, true, 0] },
      { checkpoint: "closed", value: [0, 0] },
    ],
  };
}
