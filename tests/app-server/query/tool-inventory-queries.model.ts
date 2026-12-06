export function expectedHistory(last: string) {
  return [{ checkpoint: "reads", value: [1, Array.from(new Set(["thread-a", last]))] }];
}
