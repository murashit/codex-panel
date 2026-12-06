export function expectedPages({ pages, archived }: { pages: string[][]; archived: boolean; cycleIndex: number }) {
  const visible = pages.flatMap((row, i) => row.flatMap((kind, j) => (kind === "interactive" ? [`thread-${i}-${j}`] : [])));
  return [false, true].flatMap((cycle) => [
    ...pages.map((_, i) => ({
      checkpoint: "request",
      value: ["thread/list", archived, "/vault", "recency_at", "desc", i ? `cursor-${i}` : null],
    })),
    { checkpoint: "result", value: [cycle ? "cycle" : visible, 0] },
  ]);
}
