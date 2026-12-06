export interface Selections {
  choices: { thread: string; fail: boolean }[];
  order: number[];
}
export function expectedActivation({ choices, order }: Selections) {
  let active: string | null = null,
    items: string[] = [];
  const records: string[] = [];
  const trace: { checkpoint: string; value: unknown }[] = [];
  for (const index of order) {
    const choice = choices[index];
    if (!choice) throw new Error("Missing selection");
    if (!choice.fail) records.push(choice.thread);
    const adopted = index === choices.length - 1 && !choice.fail;
    if (adopted) {
      active = choice.thread;
      items = [`reply-${index}`];
    }
    trace.push({ checkpoint: "reply", value: [adopted, active, items] });
  }
  return [...trace, { checkpoint: "side effects", value: [records, active ? 1 : 0, active ? 0 : 1, 0] }];
}
