export function expectedHistory({ id }: { id: string; event: string }) {
  return id === "thread" ? [] : [["thread", "Generated title"]];
}
