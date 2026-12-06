export function expectedHistory(current: boolean) {
  return [{ checkpoint: "completed", value: [current ? ["untrusted"] : "Web import cancelled.", 1, Number(current)] }];
}
