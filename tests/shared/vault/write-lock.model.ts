export function expectedWrites({ fails }: { keyKind: string; fails: boolean }) {
  return [
    { checkpoint: "independent", value: ["independent", []] },
    { checkpoint: "settled", value: [fails ? "failed" : "first", "next", ["next"]] },
  ];
}
