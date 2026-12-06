export type Event = "activate" | "dispose";
export function expectedSignals(events: readonly Event[]) {
  const aborted = [false];
  return ["initial", ...events].map((event) => {
    if (event === "dispose") aborted[aborted.length - 1] = true;
    if (event === "activate" && aborted.at(-1)) aborted.push(false);
    return { checkpoint: event, value: [aborted.length - 1, [...aborted]] };
  });
}
