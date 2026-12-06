export function expectedHistory({ order }: { order: readonly string[] }) {
  const done = new Set<string>();
  return order.map((event) => {
    done.add(event);
    return { checkpoint: event, value: ["a", "b"].filter((id) => done.has("rename-both") && done.has(`finish-${id}`)) };
  });
}
