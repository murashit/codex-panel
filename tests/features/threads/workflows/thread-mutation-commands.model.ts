export function expectedHistory(failures: number) {
  const files: [string, boolean][] = [];
  return Array.from({ length: failures + 1 }, (_, i) => {
    const path = `Archive/Archived Thread abcdef12${i ? ` ${i + 1}` : ""}.md`;
    files.push([path, true]);
    const result =
      i < failures ? { kind: "failed", message: "Archive failed.", exportedPath: path } : { kind: "archived", exportedPath: path };
    return { checkpoint: "attempt", value: [result, [...files], Number(i === failures)] };
  });
}
