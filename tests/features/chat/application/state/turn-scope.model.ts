export interface Visit {
  thread: string;
  deliveries: { age: number; kind: string }[];
}
export function expectedTurns(visits: Visit[]) {
  return visits.flatMap(({ thread, deliveries }, index) => {
    const turn = `turn-${index}`;
    let running = true,
      answer = "";
    const value = () => ({ thread, running, turn: running ? turn : null, rows: answer ? [[answer, turn]] : [] });
    return [
      { checkpoint: "resume", value: value() },
      ...deliveries.map(({ age, kind }, position) => {
        if (running && (age === 0 || index === 0)) {
          if (kind === "complete") running = false;
          else answer += String(position);
        }
        return { checkpoint: "delivery", value: value() };
      }),
    ];
  });
}
