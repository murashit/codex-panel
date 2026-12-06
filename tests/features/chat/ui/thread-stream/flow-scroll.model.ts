export function expectedHistory({ height, pinned }: { height: number; pinned: boolean }) {
  return [
    { checkpoint: "pinned", value: [200, false] },
    { checkpoint: "append", value: [pinned ? 200 + height : 80, false] },
  ];
}
