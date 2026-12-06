export type ConnectionEvent =
  | { kind: "connect" | "disconnect" | "notify" | "request" | "log" | "exit"; slot: number }
  | { kind: "ready" | "fail"; slot: number; retire: "immediately" | "microtask" | "never"; join?: boolean };

export function expectedConnection(events: ConnectionEvent[]) {
  let generation = 0;
  let phase: "idle" | "starting" | "connected" = "idle";
  const callers: (string | null)[] = [];
  const settle = (result: string) => {
    for (let i = 0; i < callers.length; i++) if (callers[i] === null) callers[i] = result;
  };
  const boundaries = events.map((event) => {
    const running = phase !== "idle" && event.slot % generation === generation - 1;
    const joining = event.kind === "ready" && event.join;
    const deliveryDelta = Number(running && (joining || ["notify", "request", "log"].includes(event.kind)));
    if (event.kind === "connect" || joining) {
      if (phase === "idle") {
        generation++;
        phase = "starting";
      }
      const connected = phase === "connected" && !(joining && event.retire !== "never");
      const result = connected ? `/tmp/connection-${generation}` : null;
      callers.push(result);
      if (!joining) callers.push(result);
    }
    if (event.kind === "disconnect" || ("retire" in event && event.retire !== "never")) {
      settle("stale");
      phase = "idle";
    } else if (running && event.kind === "exit") {
      settle("failed");
      phase = "idle";
    } else if (running && phase === "starting" && (event.kind === "ready" || event.kind === "fail")) {
      settle(event.kind === "ready" ? `/tmp/connection-${generation}` : "failed");
      phase = event.kind === "ready" ? "connected" : "idle";
    }
    return {
      checkpoint: "boundary",
      value: {
        generation,
        running,
        deliveryDelta,
        addedByDuplicate: 0,
        live: Number(phase !== "idle"),
        current: phase === "connected" ? "latest" : "none",
      },
    };
  });
  settle("stale");
  return [
    ...boundaries,
    { checkpoint: "callers", value: callers },
    { checkpoint: "recovered", value: ["/tmp/recovered", true, true, true, 0] },
    { checkpoint: "closed", value: 0 },
  ];
}
