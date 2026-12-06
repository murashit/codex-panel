export function expectedHistory(refocus: boolean) {
  return [
    { checkpoint: "captured", value: [true, true] },
    { checkpoint: "first", value: ["alpha"] },
    { checkpoint: "second", value: ["beta"] },
    { checkpoint: "first again", value: ["alpha"] },
    { checkpoint: "disposed", value: [] },
    ...(refocus ? [{ checkpoint: "surviving", value: ["beta"] }] : []),
    { checkpoint: "closed", value: [] },
  ];
}
